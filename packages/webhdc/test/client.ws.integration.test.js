import assert from 'node:assert/strict';
import test from 'node:test';

import { HdcClient } from '../src/index.ts';
import { AUTH_TLV, AUTH_TYPE, COMMAND } from '../src/constants.ts';
import {
  decodeHandshake,
  decodeHdcPacket,
  encodeHandshake,
  encodeHdcPacket,
} from '../src/protocol.ts';
import { encodeStringTlv } from '../src/tlv.ts';

/**
 * 模拟「浏览器 --WebSocket(裸 HW 帧)--> relay --> hdcd」链路中的服务端：
 * 每个 FakeWebSocket 同时扮演 relay 与简化版 hdcd。
 */
class FakeWsHdcd {
  #listeners = new Map();

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.binaryType = 'blob';
    this.sentPackets = [];
    this.execCommands = [];
    this.closedByClient = false;
    this.closeCode = null;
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
    const packet = decodeHdcPacket(new Uint8Array(data));
    this.sentPackets.push(packet);
    this.#handlePacket(packet);
  }

  close() {
    this.closedByClient = true;
    this.readyState = 3;
    this.#emit('close', { code: 1000 });
  }

  // ---- 测试辅助 ----

  serverOpen() {
    this.readyState = 1;
    this.#emit('open', {});
  }

  serverClose(code = 1006) {
    this.readyState = 3;
    this.closeCode = code;
    this.#emit('close', { code });
  }

  #sendPacket(channelId, command, data = new Uint8Array()) {
    const packet = encodeHdcPacket(channelId, command, data);
    this.#emit('message', { data: packet.slice().buffer });
  }

  #handlePacket(packet) {
    if (packet.command === COMMAND.KERNEL_HANDSHAKE) {
      const request = decodeHandshake(packet.data);
      this.#sendPacket(
        0,
        COMMAND.KERNEL_HANDSHAKE,
        encodeHandshake({
          authType: AUTH_TYPE.OK,
          sessionId: request.sessionId,
          connectKey: request.connectKey,
          version: 'Ver: 3.2.0d',
          buffer: encodeStringTlv({
            [AUTH_TLV.DEVICE_NAME]: 'fake-ws-device',
            [AUTH_TLV.DAEMON_AUTH_STATUS]: 'SUCCESS',
          }),
        }),
      );
      this.#sendPacket(0, COMMAND.KERNEL_CHANNEL_CLOSE, Uint8Array.of(1));
      return;
    }

    if (packet.command === COMMAND.UNITY_EXECUTE) {
      const command = new TextDecoder().decode(packet.data);
      this.execCommands.push(command);
      this.#sendPacket(
        packet.channelId,
        COMMAND.KERNEL_ECHO_RAW,
        new TextEncoder().encode(command),
      );
      this.#sendPacket(packet.channelId, COMMAND.KERNEL_CHANNEL_CLOSE, Uint8Array.of(1));
      return;
    }

    if (
      packet.command === COMMAND.KERNEL_CHANNEL_CLOSE &&
      packet.channelId !== 0 &&
      packet.data[0] === 1
    ) {
      this.#sendPacket(packet.channelId, COMMAND.KERNEL_CHANNEL_CLOSE, Uint8Array.of(0));
    }
  }

  #emit(type, event) {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function makeClient() {
  const socket = new FakeWsHdcd('ws://127.0.0.1:8080/');
  const client = new HdcClient({
    webSocketFactory: () => socket,
  });
  return { socket, client };
}

test('HdcClient connects, executes and disconnects over a WebSocket relay', async () => {
  const { socket, client } = makeClient();
  const connectPromise = client.connectWebSocket('ws://127.0.0.1:8080/');
  socket.serverOpen();
  const info = await connectPromise;

  assert.equal(info.serialNumber, '127.0.0.1:8080');
  assert.equal(info.daemon.name, 'fake-ws-device');
  assert.equal(info.daemon.authStatus, 'SUCCESS');
  assert.equal(info.interface, undefined);
  assert.equal(client.connected, true);

  const result = await client.exec('echo hello');
  assert.equal(result.stdout, 'echo hello');
  assert.deepEqual(socket.execCommands, ['echo hello']);
  assert.ok(client.deviceInfo);

  const statuses = [];
  client.on('status', (status) => statuses.push(status.state));
  await client.disconnect();
  assert.ok(socket.closedByClient);
  assert.equal(client.connected, false);
  assert.equal(statuses.at(-1), 'disconnected');
});

test('HdcClient rejects an invalid WebSocket URL before dialing', async () => {
  const { client } = makeClient();
  await assert.rejects(client.connectWebSocket('not a url'), (error) => {
    assert.equal(error.code, 'WEBSOCKET_INVALID_URL');
    return true;
  });
});

test('HdcClient surfaces a relay failure during the WebSocket handshake', async () => {
  const { socket, client } = makeClient();
  const connectPromise = client.connectWebSocket('ws://127.0.0.1:8080/');
  socket.serverClose(1001);
  await assert.rejects(connectPromise, (error) => {
    assert.equal(error.code, 'WEBSOCKET_CONNECT_FAILED');
    return true;
  });
  assert.equal(client.connected, false);
});

test('HdcClient fails in-flight operations when the relay drops the session', async () => {
  const { socket, client } = makeClient();
  const connectPromise = client.connectWebSocket('ws://127.0.0.1:8080/');
  socket.serverOpen();
  await connectPromise;

  const errors = [];
  client.on('error', (error) => errors.push(error));

  const execPromise = client.exec('sleep 100');
  socket.serverClose(1006);
  await assert.rejects(execPromise, (error) => {
    assert.equal(error.code, 'HDC_DISCONNECTED');
    return true;
  });
  assert.equal(errors.length, 1);
  assert.equal(client.connected, false);
});
