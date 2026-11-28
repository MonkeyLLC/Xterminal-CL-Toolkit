# Metabase × Cursor Bridge

二开路径：保留 Metabase 前端 Metabot UI，把 `POST /api/metabot/agent-streaming` 旁路到 `@cursor/sdk`（`local.customTools`），**不使用 / 不对外暴露 Metabase MCP**。

## 架构

```
Browser → :3001 proxy
            ├─ /api/metabot/agent-streaming → :3100 Cursor bridge
            └─ * → :3000 Metabase JAR
```

Bridge 用当前浏览器 Cookie / `X-Metabase-Session` 调用 Metabase REST（search、dataset SQL 等），并通过 SSE（AI SDK UIMessageChunk）写回侧边栏。

## 运行

```bash
# Metabase JAR 需已在 :3000
export MB_URL=http://127.0.0.1:3000
export CURSOR_API_KEY=...          # 可选；没有则走 mock 模式
export BRIDGE_PORT=3100
export PROXY_PORT=3001

npm install
npm run dev
```

然后把对外访问指向 `:3001`（或更新 Cloudflare tunnel）。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `MB_URL` | `http://127.0.0.1:3000` | Metabase |
| `CURSOR_API_KEY` | 空 | Cursor SDK；空则 mock |
| `CURSOR_MODEL` | `composer-2.5` | 模型 |
| `BRIDGE_PORT` | `3100` | Bridge |
| `PROXY_PORT` | `3001` | 前门代理 |
| `BRIDGE_ALLOW_MOCK` | `1` | 无 key 时是否允许 mock |

## 源码内嵌开关（可选）

Metabase 仓库补丁：设置 `MB_CURSOR_BRIDGE_URL=http://127.0.0.1:3100` 后，`agent-streaming` 在持久化 turn 之后把流式部分转发到 bridge（需从源码构建 Metabase）。
