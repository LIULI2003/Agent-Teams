# Monaco 编辑器迁移（Phase 0–1）

> 更新：2026-11-27。目标来自用户给的四阶段方案：先验证"会推翻方案"的 worker / LSP，
> 再换编辑器，最后接 LSP 与体验补齐。**这份文档只写现在真实做到哪、证据在哪、下一步是什么。**

---

## 一、结论先说

| 阶段 | 状态 | 证据 |
|---|---|---|
| **Phase 0** Monaco worker（editor/ts/json） | ✅ 通过 | `.run/phase0/electron-monaco/monaco-result.json`：三个 worker 都有真实往返（TS 语义 marker 721ms、JSON 语法 marker 53ms、editor diff 46ms）；页面是 `file://` + 生产构建 |
| **Phase 0** 最小 LSP（tsserver）走 MessagePort | ✅ 通过 | `.run/phase0/electron-lsp/lsp-result.json`：preload 把 `MessagePort` 交给页面主世界，页面直连 tsserver；`initialize` 136ms，`didOpen` 后 1.8s 收到 2 条 `publishDiagnostics` |
| **Phase 0** jdtls 打开真实 Java 文件出诊断 | ✅ 通过 | `.run/phase0/jdtls-result.json`：Eclipse Java 工程，17.3s ready、18.6s 拿到 3 条诊断（类型不匹配 / 变量未定义 / 语法） |
| **Phase 1** MonacoPane 替换 FileWorkspace 的 CodePane | ✅ 主体完成（真实窗口已走查） | `ui-react/src/components/monaco-pane.jsx` + `file-workspace.jsx`；生产构建通过；独立 Electron 探针验证保存/脏/外部改动/模型生命周期；**运行中的 App 通过 CDP 实测**：FileWorkspace 打开 `VendorMapper.java` 显示 Monaco（java / 0 错误），打开 `frontend/src/main.ts` 显示 3 条 TS 错误；代码区使用本机 Codex 应用的 Codex Light / Codex Dark 完整主题 |
| **Phase 2** Problems 列表 / 本地检查 | 🟡 Problems 面板已落地 | TS worker 的 marker 已经在编辑器里显示；Problems 面板聚合所有打开模型的 marker，点击跳转，修掉后自动清空；独立探针验证了"3 错误 → 改对 → 面板消失" |
| **Phase 3** vscode-languageclient / jdtls 接进产品 | 🟡 `vscode-languageclient/browser` + `vscode-shim` + jdtls 1.31/JDK21 已落地；隔离实例已走查 | `.run/phase3/electron-pane-lsp/pane-lsp-result.json`（LanguageClient：TS 3.9s / Java 20.9s 就绪，providers 全过） |
| **Phase 4** Peek / 大纲 / 格式化 / rename / 性能 / 打包 | 🟡 编辑体验大部分落地 | Peek 引用、大纲/面包屑（documentSymbol + `breadcrumbs`）、格式化（12 处 edits）、rename（2 resources / 2 edits）全部实测；10 万行 2.88MB 文件 read 38ms、Monaco 打开 353ms（总 391ms < 2s，159MB used）；`pack:dir` 已打出 1.34GB 完整包，portable 未跑通 |

**没有继续做 UI 之前的两个门都过了**（worker + MessagePort LSP + jdtls），所以 Phase 1 才开工。

---

## 二、Phase 0 的三个坑（后面的实现必须按这个来）

### 1. Electron `file://` 下的 worker

- 生产 UI 由 `win.loadFile(electron/ui/index.html)` 加载，origin 是 `file://`。
  Monaco README 明确说"HTML5 不允许 file:// 页面创建 web worker"。
- 解法：`?worker&inline`（Vite 把 worker 编成 Blob URL）。见
  [`ui-react/src/monaco/workers.js`](../ui-react/src/monaco/workers.js)。
- 三个 worker 必须分别接：`typescript/javascript → ts.worker`、`json → json.worker`、
  其余 → `editor.worker`。只接 editor worker 时 TS/JSON 诊断会静默为空。
- **Monaco 0.58 的包 exports**：`monaco-editor/language/json/json.worker` 会被
  `./*` 映射判成不可解析，必须写 `json.worker.js`（`./*.js` 映射）；TS/editor 不用。

### 2. MessagePort 从 preload 交给页面主世界

- 主进程 `MessageChannelMain` 一端接 LSP 子进程 stdio，另一端
  `win.webContents.postMessage('lsp:port', ..., [port2])`。
- preload 在 `ipcRenderer.on('lsp:port')` 里拿到端口后，用
  `window.postMessage({...}, '*', [port])` 转交给页面主世界。
  **实测可行**（`.run/phase0/electron-port/port-result.json`）。
- 页面侧由 `vscode-languageclient/browser` 的 `LanguageClient` 接管；`vscode` API 用
  `src/monaco/vscode-shim.js` 这一层薄 shim 桥接（只启用传输/生命周期，UI provider 仍由
  `lsp-providers.js` 注册）。

### 3. 两个真实服务端的启动条件

- **tsserver**：默认 `%TEMP%` 在这台机器上 `mkdir` 会 `EPERM`。必须把子进程
  `TMP/TEMP/TMPDIR` 指到工作区 `.run/tmp`；这与后端 `capability/lsp.ts` 的做法一致。
- **LSP URI 会归一化**：客户端发 `file:///D:/...`，typescript-language-server 回来的是
  `file:///d%3A/...`。按字符串全等比较会永远匹配不上；必须先 `decodeURIComponent`、
  小写、统一斜杠。
- **jdtls 要"真工程"**：只有一个 `.java` 文件时它只报
  `non-project file, only syntax errors are reported`。补 `.project` + `.classpath`
  （或 Maven/Gradle）后才会报类型错误。本机 jdtls 在 `.run/ls/jdtls131`，
  JDK 在 `.run/jdk21`（jdtls 1.31 + JDK21 已验证）。

---

## 三、Phase 1 已经落地的代码

| 文件 | 作用 |
|---|---|
| [`ui-react/src/components/monaco-pane.jsx`](../ui-react/src/components/monaco-pane.jsx) | 新代码区。模块级 `models/savedTexts/viewStates` 缓存；Ctrl+S、脏状态、外部改动横幅、流式写入、主题切换、状态栏（语言/行列/错误数） |
| [`ui-react/src/components/file-workspace.jsx`](../ui-react/src/components/file-workspace.jsx) | 只换 `<CodePane>` 这一处：`isMonacoEligible(file)` 走 `MonacoPane`（`React.lazy`），否则回退 `CodePane`；页签增加未保存圆点 |
| [`ui-react/src/monaco/workers.js`](../ui-react/src/monaco/workers.js) | editor/ts/json worker 安装 |
| [`ui-react/src/monaco/languages.js`](../ui-react/src/monaco/languages.js) | 路径 → Monaco languageId；不支持/大文件/二进制 → 回退 |
| [`ui-react/src/monaco/theme.js`](../ui-react/src/monaco/theme.js) | 根据 body 明暗属性定义唯一的 `agentteams` 主题 |
| [`ui-react/src/monaco/code-theme.js`](../ui-react/src/monaco/code-theme.js) | Codex Light / Codex Dark 的完整 tokenColors、semanticTokenColors 到 Monaco 映射 |
| [`ui-react/src/files.css`](../ui-react/src/files.css) | `.mp-shell/.mp-status/.mp-banner/.mp-problems/.fws-tab-dirty/.fws-loading` |

### 代码配色来源

代码区不再手写少量 token 颜色，也不提供第二套主题切换。颜色数据从本机
Codex `26.1120.6357.0` 安装包中的 **Codex Light / Codex Dark** 主题提取并固化到
`codex-theme-data.js`；浅色使用 `#ffffff` 背景，暗色使用 `#111111` 背景。

`code-theme.js` 会：

1. 将两侧主题各 245 组 `tokenColors` 和 `semanticTokenColors` 转成 Monaco rules；
2. 同时覆盖 TextMate scope 和 Monaco 内置 tokenizer 的短 token 名（如 `number`、`type`、`tag`）；
3. 用 `inherit: false` 防止未声明 token 落回 Monaco 自带的蓝绿红色。

回归：`node ui-react/verify-monaco-theme.mjs`。

**保留的行为**：页签、文件树、路径栏、差异入口、`chromeless`、`rev` 流式刷新、
Ctrl+S、`onOpenFile` 定义跳转入口、`tooBig` 提示（走 CodePane 回退）。

**新增的行为**：未保存圆点 + 状态栏、未保存时外部改动不覆盖而是出「重新加载 / 保留我的修改」、
按路径保存 viewState、关闭页签 dispose 模型。

### 模型生命周期

- 打开：`monaco.editor.createModel(text, language, monaco.Uri.file(path))`；
- 切换页签 / 切到差异视图：`saveViewState` → `setModel(next)` → `restoreViewState`；
- 关闭页签：`openPaths` 变化 → 不在集合里的模型 `dispose()`，同时清 `savedTexts/viewStates`；
- 组件卸载（比如切到 diff）：只保存视口，不 dispose 模型（切回来还能恢复）。

### 降级边界

- `file.tooBig`（后端 >512KB 不返回正文）→ CodePane；
- 未知后缀（`languages.js` 没有映射）→ CodePane；
- 文本前 4KB 含 NUL（二进制）→ CodePane；
- 单文件 >8MB → CodePane。

> 2026-11-27 已补：`readFile` 支持 `large:true`（Monaco 路径放宽到 16MB），FileWorkspace
> 打开文件统一带这个标志；10 万行 2.88MB 最近一次 read 38ms、Monaco 打开 353ms
> （`performance.memory` 159MB used / 228MB total）。
> CodePane 的默认 512KB 通道保留，只服务回退路径。

---

## 四、Phase 1 验证

- 构建：`cd ui-react && node node_modules/vite/bin/vite.js build` ✅（Monaco 走独立懒加载 chunk）
- 同步：`node electron/sync-ui.js`（**App 运行时 `electron/ui/assets` 可能被锁，出现
  `ENOTEMPTY` 时关掉窗口再同步**；本机已实测遇到）
- 独立探针：`.run/phase1/electron-pane`（`PANE_PROBE`）
  - 编辑器 DOM 出来；
  - TS 诊断 → 状态栏错误数；
  - 编辑 → 脏；Ctrl+S → `fileSave` 调用、脏清除；
  - `rev` 变化：不脏自动同步、脏出横幅且不覆盖；
  - 两个文件两个 model；`openPaths` 去掉后对应 model 被 dispose。

> 探针结果写在 `.run/phase1/electron-pane/pane-result.json`。

### 真实窗口走查（2026-11-27，开发态 CDP 9222）

- 打开右侧「文件页」（`.win-file-toggle`）→ FileWorkspace；页签、文件树、路径栏、差异入口都在；
- `VendorMapper.java` 点「查看文件」→ `.monaco-editor` + `.mp-shell` 出现，状态栏
  `java / 已保存 / 0 错误 / 行 1, 列 1`（Java 还没接 LSP，符合预期）；
- 从文件树打开 `frontend/src/main.ts` → 状态栏 `typescript / 3 错误`，说明 TS worker
  诊断在真实产品里工作；这 3 条主要是 Vue 项目跨文件类型没解析（见"已知问题"）；
- 关闭 main.ts 页签 → 自动回到 VendorMapper.java，Monaco 实例复用、模型切换正常；
- 主题：当前 `editor.background` = `rgb(255,255,255)` = `--dsw-alias-bg-base`；
  加 `data-ds-dark-theme` 后两者都变 `rgb(21,21,23)`，移除后恢复。
- Problems 面板：打开 `frontend/src/main.ts` 后显示 3 条（`Cannot find module 'vue'` /
  `./App.vue` 等），每条带 `src/main.ts:1:27`，点击跳转；这 3 条正是单文件 TS worker
  没有 tsconfig/别名解析导致的边界，Phase 3 用 tsserver 后应减少。

### Phase 2（本地检查 → Problems）

- 数据源：`monaco.editor.onDidChangeMarkers`（120ms 防抖）→ 汇总**所有打开模型**的 marker；
- 面板：错误/警告/提示三色，路径 `末两级:行:列`，点击当前文件直接定位，点击其他文件通过
  `onOpenFile` 切页签并带 `pendingReveal` 定位；
- 清除：marker 被 TS worker 更新为 0 时面板自然消失；模型 dispose 时同步从 `models` 移除；
- 验证：独立探针 `.run/phase1/electron-pane` 的 `diagnostics-clear` 步骤
  （把 `const n: number = "x"` 改成 `const n: number = 1` → 状态栏 0 错误 + `.mp-problem` 数 0）。

**Phase 2 还没做**：跨文件 TS 工程的 lib/别名（Phase 3 tsserver 已解决大部分）。

---

## 五、下一步（按用户方案）

1. **收尾**：重启正在用的 App（新 main/preload 生效）；跨文件定义/引用已改成按需打开
   未打开的文件；jdtls 用 `.run/ls/jdtls131` + `.run/jdk21`（JDK 21 已装）。
2. **Phase 4 剩余**：portable 安装包、离线、日志/错误上报；Monaco DiffEditor 可选
   （当前保留自研 diff 更稳）。
3. **已完成**：`vscode-languageclient/browser` 已替换掉裸 `vscode-jsonrpc` 客户端；
   `vscode` API 由 `src/monaco/vscode-shim.js` 提供最小实现。

---

## 六、Phase 3 实现（LSP 接线）

### 进程拓扑

```text
渲染进程 MonacoPane
  └─ src/monaco/lsp.js（vscode-languageclient/browser + vscode-shim）
       ├─ 请求 IPC lsp:connect（preload → main）
       ├─ preload 把 webContents.postMessage 收到的 MessagePort 用 window.postMessage 转交
       └─ BrowserMessageReader/Writer(port) → createMessageConnection
主进程 electron/lsp-host.js
  ├─ 按语言 spawn tsserver（vendor/node + .run/ls/.../cli.mjs）
  │  或 jdtls（java -jar equinox launcher -data ... -Xmx1g；不再依赖 Python 启动器）
  ├─ JDK：.run/jdk25 → JAVA_HOME → D:/JDK25/21；可用 AGENTTEAMS_JAVA 覆盖
  ├─ Content-Length 帧 ↔ MessagePort 双向桥
  └─ TMP/TEMP 指到 .run/tmp（本机 %TEMP% 会 EPERM）
```

### 已实现

- `electron/lsp-host.js`：白名单（typescript/javascript/java）、从文件向上找工程根
  （pom/gradle/.project/.classpath/tsconfig/package.json/.git）、stderr 落
  `.run/tmp/lsp-<lang>.log`、端口关闭/子进程退出清理。jdtls 直接起 `java -jar`，
  不依赖 Python；JDK 按 `.run/jdk25 → JAVA_HOME → D:/JDK25/21`，可用 `AGENTTEAMS_JAVA` 覆盖。
- `electron/preload.js` + `electron/main.js`：`lsp:connect` IPC、`lsp:port` 端口转交。
- `ui-react/src/monaco/lsp.js`：初始化握手、`workspace/configuration` 等 server→client
  请求兜底、`didOpen/didChange(250ms 防抖 + 版本号递增)/didSave/didClose`、
  hover/definition/references/completion/signatureHelp、请求超时取消、退出/断开状态。
- `ui-react/src/monaco/lsp-providers.js`：五类 Monaco provider；诊断不走 provider，
  在 MonacoPane 里 `setModelMarkers(model,"lsp",...)`，Problems 面板自动复用。
- `monaco-pane.jsx`：状态栏 `LSP 启动中… / 索引中… / 就绪 / 不可用`；LSP 就绪后关掉
  Monaco 自带 TS worker 语义诊断并清掉 `typescript` owner 的 marker（避免重复）；
  LSP 不可用时保留 TS worker 兜底。

### 验证数字（探针）

- tsserver：session 1.0s、didOpen 后 2.7s 收到 2 条诊断、hover 返回
  `const n: number`、5 次 `didChange` 只发 1 条通知（250ms 合并）。
- MonacoPane + tsserver：3.2s 就绪、2 错误；`setValue` 改成合法代码 → 0 错误；
  再改出错误 → 1 错误。
- MonacoPane + jdtls：9.2s 就绪、2 错误；同样 didChange 改对/改错分别 0/1 错误。
- **崩溃/断线**：子进程退出 → 状态栏 `LSP 不可用`；同一文件自动重连一次（显示
  `LSP 重启中…`，成功后回 `LSP 就绪`）。隔离实例实测：杀掉 tsserver 后状态序列
  `LSP 重启中… → LSP 就绪`，新 tsserver 进程起来。
- 证据：`.run/phase3/electron-lsp3/lsp3-result.json`、
  `.run/phase3/electron-pane-lsp/pane-lsp-result.json`、
  `.run/phase3/electron-pane-lsp/out-sync-ts.log`、`out-sync-java.log`。
- **真实窗口走查（隔离实例）**：用 `AGENTTEAMS_USERDATA` / `AGENTTEAMS_DB` /
  `AGENTTEAMS_PORT` / `AGENTTEAMS_CDP_PORT` 起第二个 App（不碰用户正在用的窗口），
  打开 FileWorkspace → `frontend/src/main.ts`，状态栏显示
  `typescript / LSP 就绪 / 0 错误`。说明主进程 lsp-host、preload 端口转交、MonacoPane
  三者在产品里已经接通；0 错误是因为 tsserver 读到了 `tsconfig.json` 和 vue 类型
  （之前 TS worker 单文件模式报的 3 条 `Cannot find module 'vue'` 消失了）。
- **provider 端到端**：在 MonacoPane 里把光标放到 `function f` 的 `f` 上触发
  `editor.action.showHover`，悬浮卡显示 tsserver 返回的 `function f(): string`；
  同一位置不是错误 marker，证明走的是 LSP hover provider，不是 marker hover。

### 还没验证 / 已知边界

- **运行中的 App 不会自动加载新 main/preload**：改的是主进程，必须重启一次；
  UI 热更新后旧窗口会显示 `LSP 不可用`（TS worker 仍兜底）。错误态状态栏有「重启」按钮
  （`app:restart`），但旧 main 还没有这个 handler，第一次仍需手动关闭重开。
- 同一文件自动重连只重试一次；连续崩溃会停在 `LSP 不可用`，切文件/重开可再次尝试。
- provider 的 hover / definition / references / completion / signature / formatting / rename
  都已端到端走查（hover/Peek/参数提示用编辑器动作，其余直接调 provider）。
- 跨文件 F12 定义已通（A.ts → B.ts）；跨文件 references Peek 也已通（references 返回
  A/B 两个文件，provider 按需读盘建模型，Peek 显示 3 个引用）。
- jdtls 用 **.run/ls/jdtls131 + .run/jdk21**（JDK 21）。**Maven 导入已通**：把 jdtls 子进程的
  `USERPROFILE/HOME` 指到 `.run/m2home`、加 `-Dmaven.repo.local=.run/m2` +
  `-Duser.home=.run/m2home` 后，真实 Maven 工程返回 3 条诊断；旧 workspace 里
  缓存的失败 project 需要清一次（或 `AGENTTEAMS_JDTLS_DATA` 指新目录）。
  `.run/ls` 已加 extraResources，但未实际打安装包。
- `vscode-languageclient/browser` 已接入：`lsp.js` 用 `LanguageClient` + MessagePort
  reader/writer，`vscode` API 由 `src/monaco/vscode-shim.js` 提供最小实现（不引
  `monaco-languageclient` 的整套 VS Code 服务）。Monaco provider 仍由本仓库
  `lsp-providers.js` 注册，避免 LanguageClient 自带 provider 与现有 UI 重复。

---

### Phase 4（编辑体验）

- **Peek 引用**：references provider + 编辑器动作，实测 Peek 显示 `References (2)`。
- **Peek 引用（跨文件）**：references provider 对未打开的目标文件 `readFile` 建模型，
  Peek 能列出 A.ts / B.ts 的 3 个引用；模型按需创建，页签全关时统一 dispose。
- **跨文件定义**：F12 用自定义 action：LSP `definition` 返回目标文件后，`readFile` →
  FileWorkspace `onOpenFile` 开页签 → `pendingReveal` 定位。探针实测从 `A.ts` 跳到 `B.ts`。
- **边界**：未打开文件的 rename 现在按需建模型并自动落盘，但当前打开文件仍是普通脏状态；
  foreign model 在页签全关时统一 `disposeForeignModels()`，被页签接管时 `claimForeignModel()` 移出临时集合。
- **jdtls provider**：同一套 provider 在 Java 上实测 hover（`int x - demo.Broken.main(String[])`）、
  symbols（`demo` / `Broken`）、format（4 处 edits）都返回；TS 上 references/rename 也通过。
- **大纲 / 面包屑**：documentSymbol provider，`breadcrumbs.enabled=true`；Ugly.ts 返回 4 个符号。
- **格式化**：documentFormatting provider，Ugly.ts 返回 12 处 edits。
- **rename（跨文件）**：rename provider 对未打开目标按需建模型（`toWorkspaceEdit` async），
  Monaco 应用编辑后 foreign model 200ms 自动 `fileSave`；当前打开文件仍按普通脏状态由用户保存。
  探针 rename 返回 3 resources / 3 edits。
- **10 万行**：`.run/phase4/large-100k.ts`（2.88MB / 100,001 行）最近一次 read 38ms、
  Monaco 打开 353ms、总 391ms；`performance.memory` 约 159MB used / 228MB total / 3.5GB limit；
  证据 `.run/phase4/electron-perf/perf-result.json`。
- **大文件读取**：`readFile` 新增 `large:true`（16MB 上限），FileWorkspace 打开统一带；
  CodePane 的 512KB 默认通道保留给回退路径。隔离实例里直接调 RPC：
  同一文件默认 `tooBig:true / chars:0`，`large:true` 返回 `tooBig:false / chars:2,877,790`。
- **打包**：`electron/package.json` 的 extraResources 已加
  `.run/ls/jdtls → ls/jdtls` 与 `.run/ls/node_modules → ls/node_modules`；
  [lsp-host.js](../electron/lsp-host.js) 会按
  “开发态 `.run/ls` → 打包 `resources/ls`”找资产，`TMP`/jdtls workspace 在打包态放
  `userData`。已用 `electron-builder --dir` 打出 **1.34GB** 的 `win-unpacked`（含
  `engine` + `engine/node_modules`），并实际启动验证：**TS LSP 就绪**，Java LSP 也能
  起 jdtls 并完成 Maven 导入；`resources/ls`、`vendor/node`、`app.asar` 都在。
  剩余问题：Windows 260 字符限制；已加 [electron/build-short.mjs](../electron/build-short.mjs)
  （`npm run pack:dir` / `pack:zip` / `pack:nsis`），从短路径 junction 构建并输出到
  `C:\at-build\out`。**正式分发形态是 NSIS 安装程序**（`npm run dist` = `pack:nsis`，
  产物 `AgentTeams-Setup-<版本>.exe`，可改安装目录、装完留开始菜单/桌面快捷方式）：
  2026-12-25 起把 `build.win.target` 从 `zip` 改成 `nsis`，因为用户要的是安装包不是压缩包。
  安装器图标用 `icon/icon.ico`，`pack:lite` 出 `AgentTeams-Setup-<版本>-lite.exe`（不带 Java LS）。
  zip 仍可打（`pack:zip`），但不是发布形态。portable target 仍下线（NSIS 自解压启动器会卡住，
  那是 portable 的坑，标准 nsis 安装器不受影响）。
  早前实测 `--zip` 打出 **692MB zip（解压约 1.67GB）**，含 `ls/jdtls131` 和 `ls/jdk21`，不再需要外部 JDK。
  启动崩溃的根因是 Electron 44 在 `ready` 前调用 `app.getPath("userData")` 会原生崩溃（0x80000003），
  已改成 `APPDATA/AGENTTEAMS_USERDATA` 推导默认目录。
- **JDK**：**随包**。`.run/jdk21` 已通过 extraResources 复制到 `resources/ls/jdk21`，
  `lsp-host` 在打包态直接从那里找 JDK21；不再要求外部 `AGENTTEAMS_JAVA` / `JAVA_HOME`。
  开发态仍优先 `.run/jdk21`。
- **离线/错误上报**：LSP 日志落 `lsp-tmp/lsp-<lang>.log`；状态栏在 `LSP 不可用`
  时显示「日志」「报告」「重启」。「报告」调 `lsp:report` 导出会话信息 + 日志尾部 JSON；
  设置 `AGENTTEAMS_REPORT_URL` 时还会 POST 到该地址（本地测试 `uploaded:true`），
  未设置则只保存本地文件。
- **Maven**：`.run/m2` + `USERPROFILE/HOME=.run/m2home` 后真实 Maven 工程 13.4s
  返回 3 条诊断；旧 workspace 的失败 project 需要清一次。

---

## 七、已知问题 / 技术债

| 问题 | 影响 | 处理时机 |
|---|---|---|
| Monaco 懒加载 chunk 约 14.6MB（`editor.main` 带全部语言） | 首次打开文件慢、安装包大 | Phase 4 按需 import 语言 + 去掉未用语言 |
| worker 仍各自 0.4–7MB | 同上 | 与上一条一起做 |
| TS/JS 在 LSP 不可用时仍有 TS worker 单文件诊断 | 跨文件类型/别名不准 | 已按语言在 LSP 就绪时关闭 worker，失败时回退 |
| Java LSP 不可用时只有语法高亮（无 Java worker） | 状态栏会显示 `LSP 不可用` | 重启 App / 检查 jdtls 与 `.run/tmp/lsp-java.log` |
| 关闭整个 FileWorkspace 时模型可能留在模块级缓存 | 内存占用 | Phase 2 加 `disposeAll` 或由 FileWorkspace 在卸载时通知 |
| `.run/ls` 打包 | 正式 target 是 zip：692MB zip（含 `jdtls131` + `jdk21`）；portable target 已移除；JDK 已随包 | 打包阶段收口 |
| jdtls JDK | `.run/ls/jdtls131` + JDK21 已验证；旧 `.run/ls/jdtls` 1.8.0 要求 JavaSE 25，仅备份 | 打包时只带 jdtls131；旧目录可删 |
| jdtls Maven 导入 | 已通过 `USERPROFILE/HOME=.run/m2home` + `.run/m2` 绕过本机 `.m2` ACL；旧 workspace 缓存的失败 project 要清一次 | 首次使用如仍报 ACL，删 `.run/ls/jdtls-workspace` 或设 `AGENTTEAMS_JDTLS_DATA` |
| `monaco-editor` / `vscode-jsonrpc` / `vscode-languageclient` 是手工解包进 `ui-react/node_modules`，`pnpm-lock.yaml` 未更新 | 干净环境 `pnpm install --frozen-lockfile` 会失败/被还原 | 下次动依赖时用匹配版本的 pnpm 重新生成 lock；package.json 已声明这些依赖 |

---

## 八、IDE 体验层（2026-12-22）

这一轮把"编辑器只是能看代码"补成"像个 IDE"。参照物是 IntelliJ IDEA /
OpenIDEA（`l0ng-ai/openidea`，Rust + Tauri 的原生 IDE）的交互，但**没有内嵌它**
——原因见下。

### 1. 为什么没有把 OpenIDEA 本体嵌进来

OpenIDEA 的对外扩展面只有三个，**没有一个是"把 IDE 塞进我们的 Electron 窗口"**：

| 扩展面 | 真实作用 |
|---|---|
| `openidea` CLI（`crates/ide-cli`） | 只有 `open` / `--new-window` / `diff` / `--help`。Windows 上走命名管道 `\\.\pipe\openidea-<hash>`，一行 JSON 进一行 JSON 出，协议是 `Request{version,targets[{path,line,column}],diff,new_window}`，回复 `Ok` 或 `Error`。**只能让已运行的 OpenIDEA 打开文件/目录、拉起 diff，没有任何读文件 / 查符号 / 搜内容的接口。** |
| `ide-web` crate | 名字容易误会：它**不是** IDE 的 Web 版，是预览服务器（IntelliJ 那套 63342 端口 + `/api/file/<path>`，给浏览器预览用）。 |
| 插件 SDK（`sdk/rust/` + `wit/`） | Rust 写的 WASM 插件，跑在 OpenIDEA **内部**（需要 Rust 工具链），不是把它塞进别的壳。 |

另外 `sdk/` 目录下**只有 `rust/`，没有 JS/TS SDK**；`crates/ide-sdk` 名字有误导性，
实际是"解释器 / 工具链发现"（Python / Node / Rust / Go / TS 的 venv、pip、run 配置）。
它的前端是 TS + **CodeMirror 6 / Lezer**（不是 Monaco），靠 Tauri `invoke()` 和 60+ 个 Rust crate 通信 ——
把它的 UI 搬进 Electron 等于把 Tauri IPC 整个换成 Electron IPC（移植一个 IDE），
内核进 Electron 则要编成 native addon 并把整棵 Rust 依赖树塞进安装包。

**所以：OpenIDEA 本体不嵌，交互照着它抄。**
它的编辑器内核是 **CodeMirror 6 + Lezer**（`src/editor/`，739 个文件，自带 angular / jsp /
django / freemarker / astro 等 lezer 语法），跟我们的 Monaco 是两套东西 —— 但两边都是
「能嵌进网页的编辑器内核」，所以**抄交互、自己的能力自己建**这条路是通的。
真要把它那 739 个文件搬进来，得连它那套 Tauri `invoke()` 后端一起搬（语言服务、补全、
结构化导航全在 Rust 侧），那是移植一个 IDE，不是一个功能。

顺带把 OpenIDEA 接成了**外部编辑器**：`electron/editors.js` 白名单里加了
`openidea` 条目（标准安装路径 + 「盘根 + 常见应用目录」的有界扫描，
本机 `D:\应用\OpenIDEA\openidea.exe` 能自动识别，探测耗时约 350ms）。
用户在编辑器里挑它，就等于把工作区交给真正的 OpenIDEA 打开。

> **「在编辑器里挑了 OpenIDEA，为什么应用里的代码没变？」**——
> 因为这个下拉是**外部编辑器**入口：它只决定「点『打开』时拉起哪个程序」，
> 不会接管应用内的代码区。应用内的代码区是 Monaco + 上面那一整套 IDE 体验层
> （33 种语法高亮 / 跳转定义 / Git 并排 diff / 断点 / 命令面板）。
> 这两条是互补关系：外面用真 OpenIDEA 写代码，里面用我们这套看代码、管 Git、跑调试。
> 同理，**外部编辑器改完文件切回应用，代码必须变** —— 这条链路以前是断的
> （见下面第 2 节里的「外部编辑器回读」）。

### 2. 这一轮加了什么

| 能力 | 落点 | 说明 |
|---|---|---|
| **Search Everywhere** | `backend-ts/rpc/ide.ts` + `ui-react/src/components/search-everywhere.jsx` | `Ctrl+Shift+P` 全局唤起。后端一次性给全工作区的**文件 + 符号索引**（30 秒 TTL 缓存），前端在本地做模糊匹配（`ui-react/src/lib/fuzzy.js`），所以打字时零往返。命令 / 文件 / 符号三组结果。 |
| **符号索引** | `backend-ts/rpc/ide.ts` | 按语言逐行扫源码抽符号（TS / JS / Python / Java / Go / Rust / C++ / C# / PHP / Ruby / Swift / Kotlin / Dart / Lua / Scala / Shell…），带行号与容器归属（方法归到它所在的类）。 |
| **Go to Definition / References / Rename / 大纲** | 已有 LSP 能力 | `textDocument/definition` / `references` / `rename` / `documentSymbol` 的 provider 早就在 `monaco/lsp-providers.js` 里注册好了（TS / JS / Java），这次只是把它们暴露进命令面板与搜索结果。 |
| **Git 面板** | `ui-react/src/components/git-panel.jsx` | 分支 + 已暂存 / 未暂存 / 未跟踪三组改动 + 暂存 / 取消暂存 / 切分支 / 提交。数据来自新的结构化 Git RPC，不再解析 `git status --porcelain` 文本。写操作都在后端做工作区越界检查。 |
| **并排 diff** | `ui-react/src/components/monaco-diff.jsx` | Monaco DiffEditor 左右两栏（HEAD 版本 vs 工作区当前版本），替换原来自绘的 unified diff。 |
| **内置终端** | 已有，本轮核对 | `ui-react/src/pty.jsx` + `main.jsx` 的 `DockTerminal`：多页签 PowerShell、运行中进程页签、自动识别 dev server 地址、可拖拽高度 —— 已经齐了，没有重写。 |
| **调试器（DAP）** | `electron/dap-host.js` + `ui-react/src/monaco/dap.js` + `ui-react/src/components/debug-panel.jsx` | 主进程起调试适配器子进程、把 MessagePort 交给页面；页面侧跑 JSON-RPC。面板含启动 / 继续 / 跳过 / 步入 / 步出 / 停止、断点列表、变量、调用栈、输出。断点存在 `ui-react/src/lib/debug-state.js`，Monaco 点左边距与面板看到的是同一份。 |
| **外部编辑器回读** | `ui-react/src/components/monaco-pane.jsx` + `code-pane.jsx` | 窗口重新获得焦点 / 页面重新可见时重新读盘。**没有这条，外部编辑器改完文件切回来是旧内容** —— 后端不知道磁盘变了（它只在 `rev` 变化时才通知）。有本地未保存修改时不覆盖，弹「重新加载 / 保留我的」。 |
| **用外部编辑器打开当前文件** | `ui-react/src/components/file-workspace.jsx` + `electron/editors.js` | 文件区页签栏一枚按钮，打开**当前文件**（不是整个工作区），并把光标行列带过去（OpenIDEA 的 CLI 认 `--line/--column`，由 `editorArgs()` 拼；别的编辑器不传）。 |

### 3. 代码颜色为什么以前很朴素

**根因找到了**：TextMate 语法以前只注册了 5 种语言（typescript / javascript /
java / json / xml），而 `monaco/languages.js` 声明了 60+ 种 —— python / rust / go /
cpp / csharp / php / ruby / swift / yaml / css / html / markdown / sql / shell 全都
退回 Monaco 内置 tokenizer，出来的颜色只有「关键字一种色 + 其余一种色」。

现在从 `@shikijs/langs`（本来就是依赖）取 grammar，**接了 33 种**，
scope 对照表在 `ui-react/src/monaco/textmate-langs.js`（单独成文件是为了能被
纯 node 的验收脚本直接读）。顺带修掉两个映射 bug：

- `.c` / `.h` 原来映射到 Monaco 根本不存在的 `"c"` 语言 id → 打开就是纯文本，
  现在走 `cpp`。
- `.vue` / `.svelte` 原来退回 `html`，现在用自己的语法。

### 4. 验收

| 用例 | 覆盖 |
|---|---|
| `backend-ts/verify-ide-rpc.mjs` | 符号抽取（行号 / 类型 / 容器归属）、索引缓存与跳过黑名单目录、Git 状态 / diff / 暂存 / 提交、越界与非法参数拒绝 |
| `backend-ts/verify-dap-host.mjs` | DAP 帧解析（粘包 / 半包 / 坏 JSON）、适配器路径校验（拒绝且不 spawn）、会话清理 |
| `ui-react/verify-fuzzy.mjs` | 模糊匹配的顺序 / 连续加分 / 驼峰边界 / 长度惩罚；断点状态的路径归一化 / 去重 / 增删 / 订阅 |
| `ui-react/verify-textmate-langs.mjs` | 语法覆盖：`languages.js` 能产出的语言，要么 Monaco 内置，要么有 TextMate 语法 |
| `electron/verify-editors.mjs` | OpenIDEA 白名单条目 + 非标准目录扫描 + 用户自选时的归类 |

### 5. 同一轮修掉的三个真问题

前两个是**新能力把旧守卫的盲点顶出来**的，第三个是**样式没走主题桥**：

1. **`verify-electron-ipc.mjs` 的 exposed 表按方法名取键** —— `lsp.connect` 和
   `dap.connect` 同名，后写的把先写的覆盖掉了。于是覆盖后 `lsp:connect` 被误判成
   "注册了但前端调不到"，`dap:connect` 被误判成 "main 没注册"。
   守卫改成**按命名空间解析** preload 的嵌套对象（`命名空间.方法` → 通道），
   顺手把整行注释从属性前面剥掉（否则注释会把键名粘掉、整段解析不到）。
2. **`dap:connect` 原来注册在 `electron/dap-host.js` 里** —— 守卫只扫 `main.js` 的
   `ipcMain.handle("…")` 字面量。改成和 `lsp:connect` 同款，直接在 `main.js` 里写
   `ipcMain.handle("dap:connect", connectDap)`。
3. **`files.css` 新增的 12 处 6 位硬编码色值** —— 全部换成 `--hc-*` 桥变量
   （`--hc-amber` / `--hc-ok-3` / `--hc-danger-3` / `--hc-warn`），
   并删掉 4 条多余的暗色覆盖：`--dsw-alias-*` 在 `styles.css` 里本来就随
   `body[data-ds-dark-theme]` 换指向，写死反而把它盖回去。`files.css` 硬编码回到 27 个（预算 30）。

连带把 **D-2 CSS 预算按 `docs/DEBT.md` 里写明的规则上调 28,000 → 28,600**
（IDE 体验层的 `files.css` 净增约 530 行），脚本与文档同步。
