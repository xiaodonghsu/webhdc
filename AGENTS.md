# AGENTS.md

pnpm monorepo（pnpm@10.28.2，Node >= 20，全 ESM）。浏览器通过 WebUSB 直连 HarmonyOS/OpenHarmony 设备的 HDC 客户端，也可经 WebSocket 中继连接设备端 hdcd。

## 常用命令

- `pnpm check` — 完整门禁：format:check → lint → typecheck → test → build。提交前以它为准。
- `pnpm dev` — 先构建 core，再启动 demo 的 vite dev server。
- `pnpm --filter @webhdc/core test` — core 测试 = build + 类型测试（`test-d/`，tsc noEmit）+ `tsx --test`。测试用 FakeHdcDevice 模拟 hdcd，无需真机。
- `pnpm --filter @hdc-web/demo test` — `node --import tsx --test test/*.test.ts`。

## 包边界与构建顺序

- `packages/webhdc`（`@webhdc/core`）：零运行时依赖的 HDC 3.x 客户端，tsup 打包为单一 ESM `dist/index.js` + `dist/index.d.ts`。保持零依赖。
- `apps/demo`（`@hdc-web/demo`）：Vite + React 演示页（私有），`workspace:*` 依赖 core 的 `dist/` 产物；有 `index.html` 和 `devtools-frame.html` 两个 vite 入口。
- **demo 消费的是 core 的构建产物**：改 core 源码后必须重新 build，demo 的 dev/typecheck 才能看到变化。root 的 `dev`/`typecheck`/`build` 已按此顺序串好，单独在 apps/demo 下执行时需自行先 build core。

## core 分层（packages/webhdc/src）

- `transport.ts` — `HdcTransport` 接口 + `HdcTransportOptions`（sessionId + `sendBlock` + `onBlock` + `onError`），传输层抽象。
- `usb-transport.ts` — `HdcWebUsbTransport`：USB 专属层（11 字节 `UB` 头分帧、dummy header、bulk 端点），implements `HdcTransport`。
- `ws-transport.ts` — `HdcWebSocketTransport`：WebSocket 承载（hdcd TCP 帧格式，裸 `HW` 包自定界，内部处理粘包/半包），implements `HdcTransport`。
- `protocol.ts` — HDC 包（`HW` 头）与 protobuf wire 编解码，与传输无关。
- `client.ts` — `HdcClient`：握手、RSA 鉴权、channel（exec/shell/file/forward）生命周期。USB 走 `connect()`，WebSocket 走 `connectWebSocket(url)`；`HdcClientOptions.webSocketFactory` 可注入 WebSocket 构造器。
- `auth.ts`（IndexedDB RSA-PSS 密钥）、`forward.ts`（fport 虚拟流）、`constants.ts`（`COMMAND` 等）。
- `docs/protocol.md` 是 wire 协议的唯一文档，协议相关改动前先读。

## WebSocket 传输（已实现）

浏览器 `HdcClient.connectWebSocket(url)` → 设备侧 WebSocket-to-TCP 中继（如 `WebSocketToTcpHOS`，不在本仓库）→ hdcd TCP 监听端口（`persist.hdc.port`，默认 8710）。要点：

- TCP/WebSocket 承载为裸 `HW` 包字节流，无 USB 的 `UB` 分帧；结论已对照上游 `developtools_hdc` 源码确认并记录在 `docs/protocol.md` 的「TCP / WebSocket 承载」章节。
- 中继规格见 `docs/ws-relay.md`：透明双向字节管道，不做任何 HDC 协议解析。
- 注意：`https://` 页面连 `ws://` 会被混合内容策略拦截，线上需 `wss://`；Node 20 无稳定全局 WebSocket，测试必须注入 fake。

## 约定

- TS 源码内相对导入写 `.js` 后缀（NodeNext）；所有包 `"type": "module"`。
- core 测试是普通 `.js`（node:test），经 tsx 直接 import `../src/*.ts`。
- Prettier：单引号、100 列、尾逗号 all；ESLint 9 flat config。
- 文档与注释用中文。

## CI / 发布

- npm 发布：推 `v*` tag 触发 `.github/workflows/publish.yml`，tag 必须与 `packages/webhdc/package.json` 的 version 一致；走 npm Trusted Publishing（不设 NODE_AUTH_TOKEN）。
- demo 部署：`deploy.yml` 为手动 workflow_dispatch，推到 yearsyan.github.io 仓库的 `/webhdc` 目录；vite `base` 固定为 `/webhdc/`。
