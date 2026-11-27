# Vendored: `@deepseek-ai/dsh-otel` 0.2.2-alpha.2

来源：`npm pack @deepseek-ai/dsh-otel@0.2.2-alpha.2`（2026-11-27 拷入 `engine/otel`）。
DSH 仓库这个包在 `packages/telemetry/otel`，本仓库的 `engine/` 拷贝没带它，导致
`session-session-telemetry-otel` 注入不到 `ctx.otel`。

## 对上游源码做的两处适配

1. `import { Service } from "@deepseek-ai/cordis"` → `"../../cordis/lib/index.js"`
   （仓库内的 engine 包一律用相对导入，不走包名）。
2. `got.post(...)` → Node `fetch`（仓库没装 `got`；`fetch` 还能顺带吃到
   `AT_OTEL_*` / `HTTP(S)_PROXY` 的出站代理）。重试语义由调用方的 batch processor 兜底，
   不再做 got 的 5 次重试。

其余逻辑（`createEventReporter` / `createSessionLogReporter`、byte-bounded session log、
OTLP/HTTP JSON 上报）保持上游原样。

## 依赖

`engine/node_modules/@opentelemetry/*`（sdk-logs / otlp-transformer / otlp-exporter-base /
resources / core / api-logs）已在仓库里，实测 0.301.x / 3.x 版本与这份 0.2.2-alpha.2 代码兼容。
若将来升级 OTel 依赖，先跑 `backend-ts/verify-otel-feedback.mjs` 和
`backend-ts/verify-otel-export.mjs`。
