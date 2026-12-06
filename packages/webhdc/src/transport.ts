import type { ByteInput } from './bytes.js';

/**
 * 传输层构造选项。sessionId 仅在 USB 承载（UB 头）中参与分帧；
 * TCP/WebSocket 承载的会话 id 只出现在握手 payload 中，传输层不使用。
 */
export interface HdcTransportOptions {
  sessionId: number;
  onBlock?: (block: Uint8Array) => void | Promise<void>;
  onError?: (error: Error) => void;
}

/**
 * HDC 传输层抽象：负责把完整的 HDC 数据包（`HW` 头 `HdcPacket` 字节串）
 * 在某种承载上收发。`onBlock` 交付的必须是恰好一个完整包。
 */
export interface HdcTransport {
  open(target?: unknown): Promise<void>;
  close(options?: { reset?: boolean }): Promise<void>;
  sendBlock(block: ByteInput): Promise<number>;
}
