import { concatBytes, toUint8Array, type ByteInput } from './bytes.js';
import { HDC } from './constants.js';
import { HdcDisconnectedError, HdcError, HdcProtocolError } from './errors.js';
import type { HdcTransport, HdcTransportOptions } from './transport.js';

const ASCII_H = 0x48;
const ASCII_W = 0x57;
const WEBSOCKET_OPEN = typeof WebSocket === 'undefined' ? 1 : WebSocket.OPEN;

/** 单个 HDC 包（11B HW 头 + protect + data）的防御性上限 */
const MAX_PACKET_SIZE = 1024 * 1024;
/** PayloadProtect（protobuf varint 结构）远小于该值，超出即视为流错位 */
const MAX_PROTECT_SIZE = 1024;

export interface HdcWebSocketTransportOptions extends HdcTransportOptions {
  /** relay 的 WebSocket 地址，如 `ws://192.168.1.10:8080/` */
  url: string;
  /** WebSocket 构造函数注入点（测试用），默认使用全局 WebSocket */
  webSocketFactory?: (url: string) => WebSocket;
}

function defaultWebSocketFactory(url: string): WebSocket {
  return new WebSocket(url);
}

/**
 * 基于 WebSocket 的 HDC 传输。
 *
 * 承载格式与上游 hdcd 的 TCP 通道一致：字节流里直接就是裸 `HdcPacket`
 * （`HW` 头自定界，无 USB 的 11 字节 `UB` 分帧），由中继把 WebSocket
 * binary message 与 hdcd TCP 连接做透明双向转发。本类负责处理粘包/半包，
 * 每个 `onBlock` 恰好交付一个完整数据包。
 */
export class HdcWebSocketTransport implements HdcTransport {
  #url: string;
  #webSocketFactory: (url: string) => WebSocket;
  #socket: WebSocket | null;
  #buffer: Uint8Array;
  #dispatchQueue: Promise<void>;
  #closing: boolean;
  #onBlock?: (block: Uint8Array) => void | Promise<void>;
  #onError?: (error: Error) => void;

  constructor({
    url,
    webSocketFactory = defaultWebSocketFactory,
    onBlock,
    onError,
  }: HdcWebSocketTransportOptions) {
    this.#url = url;
    this.#webSocketFactory = webSocketFactory;
    this.#socket = null;
    this.#buffer = new Uint8Array();
    this.#dispatchQueue = Promise.resolve();
    this.#closing = false;
    this.#onBlock = onBlock;
    this.#onError = onError;
  }

  get url(): string {
    return this.#url;
  }

  async open(): Promise<void> {
    if (this.#socket) {
      throw new HdcError('WebSocket 传输已打开', { code: 'WEBSOCKET_ALREADY_OPEN' });
    }
    const socket = await this.#connect();
    this.#socket = socket;
    socket.addEventListener('message', (event) => this.#handleMessage(event));
    socket.addEventListener('close', () => this.#handleClose());
  }

  async sendBlock(block: ByteInput): Promise<number> {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WEBSOCKET_OPEN) {
      throw new HdcDisconnectedError('WebSocket 连接未打开');
    }
    const data = toUint8Array(block);
    socket.send(data);
    return data.byteLength;
  }

  async close(): Promise<void> {
    const socket = this.#socket;
    if (!socket) {
      return;
    }
    this.#closing = true;
    this.#socket = null;
    this.#buffer = new Uint8Array();
    try {
      socket.close();
    } catch {
      // 连接可能已由对端关闭。
    }
  }

  #connect(): Promise<WebSocket> {
    const url = this.#url;
    return new Promise((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = this.#webSocketFactory(url);
      } catch (error) {
        reject(error instanceof Error ? error : new HdcError(String(error)));
        return;
      }
      socket.binaryType = 'arraybuffer';
      const cleanup = () => {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('close', onClose);
      };
      const onOpen = () => {
        cleanup();
        resolve(socket);
      };
      const onError = () => {
        cleanup();
        reject(new HdcError(`WebSocket 连接失败: ${url}`, { code: 'WEBSOCKET_CONNECT_FAILED' }));
      };
      const onClose = (event: CloseEvent) => {
        cleanup();
        reject(
          new HdcError(`WebSocket 连接被关闭 (${event.code})`, {
            code: 'WEBSOCKET_CONNECT_FAILED',
          }),
        );
      };
      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
    });
  }

  #handleMessage(event: MessageEvent): void {
    const data: unknown = event.data;
    let chunk: Uint8Array;
    if (data instanceof ArrayBuffer) {
      chunk = new Uint8Array(data);
    } else if (data instanceof Uint8Array) {
      chunk = data;
    } else if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      chunk = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    } else {
      this.#fail(new HdcProtocolError('WebSocket 中继发送了非二进制数据'));
      return;
    }
    if (this.#buffer.byteLength + chunk.byteLength > MAX_PACKET_SIZE) {
      this.#fail(new HdcProtocolError('WebSocket 接收缓冲超长'));
      return;
    }
    this.#buffer = concatBytes(this.#buffer, chunk);
    this.#drain();
  }

  #drain(): void {
    while (this.#socket) {
      let packet: Uint8Array | null;
      try {
        packet = this.#extractPacket();
      } catch (error) {
        this.#fail(error instanceof Error ? error : new HdcProtocolError(String(error)));
        return;
      }
      if (!packet) {
        return;
      }
      const block = packet;
      this.#dispatchQueue = this.#dispatchQueue
        .then(() => this.#onBlock?.(block))
        .catch((error: unknown) => {
          this.#fail(error instanceof Error ? error : new HdcProtocolError(String(error)));
        });
    }
  }

  #extractPacket(): Uint8Array | null {
    const buffer = this.#buffer;
    if (buffer.byteLength < HDC.PAYLOAD_HEADER_SIZE) {
      return null;
    }
    if (buffer[0] !== ASCII_H || buffer[1] !== ASCII_W) {
      throw new HdcProtocolError('HDC 字节流中缺少 HW 魔数');
    }
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const protectSize = view.getUint16(5, false);
    const dataSize = view.getUint32(7, false);
    if (protectSize > MAX_PROTECT_SIZE) {
      throw new HdcProtocolError(`HDC payload protect 超长: ${protectSize}`);
    }
    const total = HDC.PAYLOAD_HEADER_SIZE + protectSize + dataSize;
    if (total > MAX_PACKET_SIZE) {
      throw new HdcProtocolError(`HDC 包超长: ${total}`);
    }
    if (buffer.byteLength < total) {
      return null;
    }
    const packet = buffer.slice(0, total);
    this.#buffer = buffer.slice(total);
    return packet;
  }

  #handleClose(): void {
    if (this.#closing) {
      return;
    }
    this.#socket = null;
    this.#fail(new HdcDisconnectedError('WebSocket 连接已断开'));
  }

  #fail(error: Error): void {
    this.#onError?.(error);
  }
}
