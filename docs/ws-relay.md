# WebSocket ↔ TCP 中继规格（ws-relay）

本文定义运行在鸿蒙设备侧的 **WebSocket-to-TCP 中继**（如
`WebSocketToTcpHOS`）：它把浏览器发起的 WebSocket 连接与设备本机 hdcd 的
TCP 监听端口对接，使 `@webhdc/core` 的 `HdcClient.connectWebSocket()` 能
复用与 WebUSB 相同的 HDC 协议栈。

## 拓扑

```
浏览器 (HdcWebSocketTransport)          鸿蒙设备
        │ ws://<device-ip>:<ws-port>/   │
        └──────────► WebSocket 中继 ────┤
                                        │  connect 127.0.0.1:<hdc-port>
                                        └──► hdcd (TCP, 默认 8710)
```

## 行为要求

中继是一条**透明的双向字节管道**，不做任何 HDC 协议解析：

1. **连接**：接受浏览器 WebSocket 连接（必须启用 binary 子协议，即接受
   `ArrayBuffer`/二进制 message），随后向 `127.0.0.1:<hdc-port>` 建立 TCP
   连接（`hdc-port` 来自 `persist.hdc.port`，未设置时用 8710）。任一侧连接
   失败时关闭另一侧。
2. **浏览器 → 设备**：每收到一条 WebSocket binary message，把其字节原样按序
   写入 TCP 流。**允许**把大 message 分片写入，但必须保序、不丢不改。
3. **设备 → 浏览器**：把 TCP 流读到的字节按任意大小分片，作为 WebSocket
   binary message 原样发送。分片边界任意（TCP 是字节流），浏览器端解析器
   自行处理粘包/半包。
4. **关闭**：任一侧断开（WebSocket close / TCP FIN 或 RST）时，中继关闭另一
   侧连接。
5. **超时**：无 HDC 层心跳要求；建议对完全空闲的连接保留不少于 3600s 的
   超时（对齐上游心跳阈值），避免长时间空闲被杀。

## 帧格式

承载格式与 hdcd TCP 通道一致（详见 `docs/protocol.md` 的「TCP / WebSocket
承载」）：

- 字节流内容 = 连续的裸 HDC 数据包（`HW` 头 + protobuf `PayloadProtect` +
  payload），**没有** WebUSB 的 11 字节 `UB` 分帧头。
- 中继不理解也不需要理解该结构；所有解析在浏览器侧完成。

## 约束与注意事项

- **明文 `ws://` 与 `wss://`**：浏览器从 `https://` 页面连接 `ws://` 会被混合
  内容策略拦截（目标为 `localhost` / `127.0.0.1` 时除外），线上部署需
  `wss://`。让中继支持 TLS 的常见方式：
  - 中继自身开启 TLS 监听：有域名时使用 ACME（如 Let's Encrypt）签发证书；
    无域名时可先用自签证书，并在浏览器中访问一次
    `https://<设备IP>:<端口>/` 接受证书，之后 `wss://` 即可复用该信任。
  - 设备侧不便落证书时，由局域网内的反向代理（nginx / caddy 等）终结
    TLS，再把明文流量转发给中继端口。
- **单连接单会话**：一个 WebSocket 连接对应一条 hdcd TCP 连接与一个 HDC
  session；中继如需支持多浏览器，应为每条 WebSocket 连接独立建 TCP 连接。
- **鉴权由 hdcd 完成**：RSA 授权弹窗、`DAEMON_UNAUTH` 等行为与 USB 完全
  相同，中继不参与。
