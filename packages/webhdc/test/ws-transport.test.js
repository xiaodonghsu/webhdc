import assert from 'node:assert/strict';
import test from 'node:test';

import { HdcDisconnectedError, HdcProtocolError } from '../src/errors.ts';
import { encodeHdcPacket } from '../src/protocol.ts';
import { HdcWebSocketTransport } from '../src/ws-transport.ts';

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  #listeners = new Map();

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.binaryType = 'blob';
    this.sent = [];
    this.closeEvents = [];
    this.closedByClient = false;
  }

  addEventListener(type, listener) {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.#listeners.get(type) ?? [];
    const index = list.indexOf(listener);
    if (index >= 0) {
      list.splice(index, 1);
    }
    this.#listeners.set(type, list);
  }

  send(data) {
    this.sent.push(new Uint8Array(data).slice());
  }

  close() {
    this.closedByClient = true;
    this.readyState = FakeWebSocket.CLOSED;
    this.#emit('close', { code: 1000 });
  }

  // ---- 测试辅助：模拟服务端行为 ----

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.#emit('open', {});
  }

  serverMessage(data) {
    this.#emit('message', { data });
  }

  serverClose(code = 1006) {
    this.readyState = FakeWebSocket.CLOSED;
    this.#emit('close', { code });
  }

  #emit(type, event) {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function makeTransport(options = {}) {
  const socket = new FakeWebSocket('ws://127.0.0.1:8080/');
  const transport = new HdcWebSocketTransport({
    url: socket.url,
    webSocketFactory: () => socket,
    sessionId: 0x1234_5678,
    ...options,
  });
  return { socket, transport };
}

test('HdcWebSocketTransport opens the socket with binary framing', async () => {
  const { socket, transport } = makeTransport();
  const opened = transport.open();
  socket.serverOpen();
  await opened;
  assert.equal(socket.binaryType, 'arraybuffer');
  assert.equal(transport.url, 'ws://127.0.0.1:8080/');
});

test('HdcWebSocketTransport sends raw HW packets without the UB header', async () => {
  const { socket, transport } = makeTransport();
  const opened = transport.open();
  socket.serverOpen();
  await opened;

  const packet = encodeHdcPacket(42, 1001, new TextEncoder().encode('echo hi'));
  const written = await transport.sendBlock(packet);
  assert.equal(written, packet.byteLength);
  assert.equal(socket.sent.length, 1);
  assert.deepEqual(socket.sent[0], packet);
  await transport.close();
});

test('HdcWebSocketTransport rejects sends before the socket is open', async () => {
  const { transport } = makeTransport();
  await assert.rejects(transport.sendBlock(encodeHdcPacket(0, 1)), HdcDisconnectedError);
});

test('HdcWebSocketTransport delivers one block per packet across partial and merged messages', async () => {
  const blocks = [];
  const { socket, transport } = makeTransport({
    onBlock: (block) => blocks.push(block),
  });
  const opened = transport.open();
  socket.serverOpen();
  await opened;

  const first = encodeHdcPacket(0, 1, new TextEncoder().encode('handshake-payload'));
  const second = encodeHdcPacket(7, 10, new TextEncoder().encode('stream-data'));

  // 半包：把第一个包拆成 3 段投递
  socket.serverMessage(first.slice(0, 5).buffer);
  socket.serverMessage(first.slice(5, 11).buffer);
  // 粘包：剩余的第一包与完整的第二包合并在同一条消息里
  socket.serverMessage(new Uint8Array([...first.slice(11), ...second]).buffer);
  await tick();

  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], first);
  assert.deepEqual(blocks[1], second);
  await transport.close();
});

test('HdcWebSocketTransport reports an error on a corrupted stream', async () => {
  const errors = [];
  const { socket, transport } = makeTransport({
    onError: (error) => errors.push(error),
  });
  const opened = transport.open();
  socket.serverOpen();
  await opened;

  const garbage = new Uint8Array([
    0x55, 0x42, 0x00, 0x01, 0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x08,
  ]);
  socket.serverMessage(garbage.buffer);
  await tick();

  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof HdcProtocolError);
  await transport.close();
});

test('HdcWebSocketTransport reports an error when the relay drops the connection', async () => {
  const errors = [];
  const { socket, transport } = makeTransport({
    onError: (error) => errors.push(error),
  });
  const opened = transport.open();
  socket.serverOpen();
  await opened;

  socket.serverClose(1006);
  await tick();
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof HdcDisconnectedError);
  await assert.rejects(transport.sendBlock(encodeHdcPacket(0, 1)), HdcDisconnectedError);
});

test('HdcWebSocketTransport stays silent when closed on purpose', async () => {
  const errors = [];
  const { socket, transport } = makeTransport({
    onError: (error) => errors.push(error),
  });
  const opened = transport.open();
  socket.serverOpen();
  await opened;

  await transport.close();
  assert.ok(socket.closedByClient);
  await tick();
  assert.equal(errors.length, 0);
});

test('HdcWebSocketTransport rejects the connection when the relay closes during handshake', async () => {
  const { socket, transport } = makeTransport();
  const pending = transport.open();
  socket.serverClose(1001);
  await assert.rejects(pending, (error) => error.code === 'WEBSOCKET_CONNECT_FAILED');
  await transport.close();
});
