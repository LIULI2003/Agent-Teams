# 发单手册（你自己看，别发给客户）

> 这一页是你的**收款操作流程**。客户只需要安装包 + 授权文件。

## 一、打包发货

**安装包已经做好了**：`.run\installer\out\AgentTeams-Setup-9.75.exe`（**50.2 MB**，Inno Setup 6 编译，中文向导）。

重新编译（改了主程序之后）：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .run\make-installer.ps1   # 老的自研安装包（208MB，可不用）
& "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe" .run\installer\AgentTeams.iss
```
Inno 版更小、带标准卸载器，建议用它。

- 客户双击 → 同意许可 → 选路径 → 安装 → 可勾选立即运行；
- 按用户安装到 `%LOCALAPPDATA%\Programs\AgentTeams`，**不需要管理员**；
- 控制面板「应用」里能看到并卸载；聊天数据不会被卸载删除。

要重新出包（改了主程序之后）：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .run\make-installer.ps1
```
脚本会：打包 payload → 编译安装器 → **静默安装一次并校验** → 卸载，最后输出
`Release\dist\AgentTeams-Setup-<版本>.exe`。

> 没买代码签名证书：客户首次运行会看到 SmartScreen「未知发布者」→「更多信息 → 仍要运行」。
> 想消除：买 OV/EV 证书后 `signtool sign /fd sha256 /tr <时间戳> /td sha256 /a <安装包>` 再发。

## 二、收款后发授权

客户在程序里点标题栏 **🔑**（或 ⚙ → 授权管理）→ 复制**机器码**发给你。

你在自己电脑上执行（PowerShell）：
```powershell
# 私钥与签单脚本已挪到 D:\AgentTeams-Keys-Backup（不在项目目录里了）
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\AgentTeams-Keys-Backup\issue-license.ps1" `
    -Machine "2717-D5CA-2969-61CE" -Name "客户公司名" -Days 365
```
- `-Days 365`：有效期；`-Days 36500` 相当于永久
- 产物：`.run\out-licenses\AgentTeams-xxxx-<到期日>.lic`

把 `.lic` 发给客户 → 客户 🔑 → **导入授权文件** → 立即生效（显示客户名与到期日）。

> 客户换电脑 = 机器码变了 = 需要重新签发（这是「单机授权」的常态，可以按次收升级费）。

## 三、绝不能外传的东西

| 文件 | 说明 |
|---|---|
| `D:\AgentTeams-Keys-Backup\license-keys\private.params.json` | **你的收钱钥匙**，泄露 = 谁都能自签授权 |
| `D:\AgentTeams-Keys-Backup\issue-license.ps1` | 签单脚本（读上面的私钥） |
| `D:\AgentTeams-Keys-Backup\keys.dpapi` | DPAPI 加密副本（只有本机能解） |

建议：把这两个文件备份到离线 U 盘/加密盘，**不要**放进任何会同步的目录（OneDrive/Git/网盘）。

## 四、客户数据出问题时

客户在 ⚙ → 数据 → 「立即备份 / 从备份恢复」自己就能处理；
备份文件在 `数据目录\..\data-backups\`（默认 `%LOCALAPPDATA%\AgentTeams\data-backups`）。

## 五、定价建议（参考，你自己定）

| 版本 | 建议价 | 说明 |
|---|---|---|
| 试用 | 免费 | 14 天全功能 |
| 个人版 | ¥199~399 / 单机永久 | 含 1 年更新 |
| 团队版（3 台） | ¥699~999 | 3 个机器码 |
| 年度更新 | ¥99~199 | 可选 |

> 定价取决于你面向的是「自己会配 API 的开发者」还是「不会配 key 的普通用户」；
> 后者建议附一份「第一次怎么填 API Key」的图文（DeepSeek 充 10 块钱够用很久）。
