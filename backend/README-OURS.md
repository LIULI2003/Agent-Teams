# 这是我们自己的引擎代码（源自 claw-code，MIT）

## 它是什么
`engine\rust\` 是完整可编译的 Rust workspace（12 个 crate），做**会话循环 / 工具 / 权限 / 提示词 / 模型调用**。
它现在位于我们仓库内部，**由我们自己的构建脚本编译**，产物是 `AgentTeams` 的引擎二进制。

## 来源与许可
```
上游：https://github.com/ultraworkers/claw-code
版本：v0.1.8（2026-10-23）
许可：MIT（见本目录 LICENSE，版权归 UltraWorkers and Claw Code contributors）
```
MIT 允许我们复制、修改、再分发，**但必须保留版权声明和许可文本**。所以：
- 本目录必须保留 `LICENSE`；
- 对外分发的安装包必须带 `THIRD-PARTY-claw-code-LICENSE.txt`；
- 我们改过的部分，可以在文件里注明「AgentTeams 修改」。

## 我们的改动（只允许加在壳层，别急着改内核）
```
● 不改他的 core（runtime / tools / api）——先保持与上游一致，方便日后升级
● 我们的改动放在：
    scripts\build-engine.ps1   编译脚本（工具链、镜像、路径都在这）
    bridge\（待加）            与他 runtime 对接的 stdio/JSON 协议（如果需要流式/工具事件）
```

## 怎么编译
```powershell
pwsh -File .run\build-engine.ps1
# 产出：engine\rust\target\release\claw.exe
# 之后复制到 Release\claw\claw.exe（脚本会自动做）
```

## 工具链（本机已就位，放在 .run 下，不进安装包）
```
.run\rust\           Rust 1.99.1（stable-x86_64-pc-windows-gnu，清华镜像装）
.run\mingw64\        MinGW-w64 GCC 16.2.0（清华 MSYS2 镜像，仅编译 C 依赖用）
.run\rust\cargo\config.toml   crates.io → 清华 sparse 镜像
```
环境变量（编译时必须）：
```powershell
$env:CARGO_HOME   = "...\.run\rust\cargo"
$env:RUSTUP_HOME  = "...\.run\rust\rustup"
$env:TMP = $env:TEMP = "...\.run\tmp"          # 本机用户 TEMP 被 ACL 限制
$env:PATH = "...\.run\mingw64\mingw64\bin;" + $env:PATH
```

## 与 C# 的关系
```
C# 负责：数据库 / 文件 / 团队与身份 / RAG / 界面桥
引擎负责：推理、工具调用、权限、提示词、token 统计
```
C# 通过 `Services\ClawLLMClient.cs`（实现 `ILLMClient`）把**所有对话路径**交给引擎；
真正的“进程内整合”（P/Invoke 调 `claw-ffi.dll`）是下一步，届时引擎跑在我们的进程里。
