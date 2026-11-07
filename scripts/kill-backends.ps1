# 结束 Agent Teams 的后端进程（建议管理员权限）
#
# 为什么需要：后端是 node.exe 跑 backend-ts/server.ts，监听 47822 起。
# 如果 App 是以"管理员身份"启动的，它起的后端也是管理员权限 ——
# 普通权限的任务管理器/PowerShell 结束它会被拒绝（Access denied），
# 于是旧后端一直占着 47822/47823…，新代码永远加载不到，界面连的还是旧进程。
#
# 用法（任选其一）：
#   A. 右键本文件 ->「使用 PowerShell 运行」
#   B. 开始菜单搜 PowerShell -> 右键「以管理员身份运行」-> 粘贴：
#        & "D:\AAAA------workspace\DeepSeek--space\Agent teams\scripts\kill-backends.ps1"
# 只看不杀：
#        ... -WhatIf
#
# 判定依据是**端口**（47822~47830），不依赖命令行 ——
# 提权进程的命令行普通权限读不到，但端口归属是系统级信息，一定读得到。

param([switch]$WhatIf)

$ErrorActionPreference = 'Continue'

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p  = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Admin)) {
    Write-Host '! 当前不是管理员权限，提权的进程会杀不掉。' -ForegroundColor Yellow
    Write-Host '  开始菜单 -> 搜 PowerShell -> 右键「以管理员身份运行」-> 重跑本脚本。' -ForegroundColor Yellow
    Write-Host ''
}

# 找监听在 47822~47830 的进程（我们的后端端口段）
$conns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -ge 47822 -and $_.LocalPort -le 47830 }

$pids = @($conns | Select-Object -ExpandProperty OwningProcess -Unique)

if ($pids.Count -eq 0) {
    Write-Host '没有后端在监听 47822~47830。' -ForegroundColor Green
} else {
    Write-Host ("找到 {0} 个后端进程：" -f $pids.Count) -ForegroundColor Cyan
    foreach ($procId in $pids) {
        $ports = ($conns | Where-Object { $_.OwningProcess -eq $procId } | Select-Object -ExpandProperty LocalPort) -join ','
        $pr = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
        $started = if ($pr) { $pr.CreationDate } else { '?' }
        $name = if ($pr) { $pr.Name } else { '?' }
        Write-Host ("  PID {0,-7} {1,-10} 端口 {2,-22} 启动 {3}" -f $procId, $name, $ports, $started)
    }

    if ($WhatIf) {
        Write-Host ''
        Write-Host '（-WhatIf：只看不杀）' -ForegroundColor Yellow
    } else {
        Write-Host ''
        Write-Host '开始结束…' -ForegroundColor Cyan
        foreach ($procId in $pids) {
            try {
                Stop-Process -Id $procId -Force -ErrorAction Stop
                Write-Host ("  [OK] 已结束 PID {0}" -f $procId) -ForegroundColor Green
            } catch {
                Write-Host ("  [失败] PID {0}：{1}" -f $procId, $_.Exception.Message) -ForegroundColor Red
                Write-Host '         这个进程权限更高。用任务管理器（以管理员身份）结束，或重启电脑。' -ForegroundColor Yellow
            }
        }
    }
}

Write-Host ''
Write-Host '复查 47822~47830：' -ForegroundColor Cyan
$left = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -ge 47822 -and $_.LocalPort -le 47830 }
if ($left) {
    foreach ($c in $left) {
        Write-Host ("  {0} -> PID {1}" -f $c.LocalPort, $c.OwningProcess) -ForegroundColor Yellow
    }
    Write-Host ''
    Write-Host '仍有占用：先关掉 App 再重跑；还是杀不掉就重启电脑。' -ForegroundColor Yellow
} else {
    Write-Host '  干净' -ForegroundColor Green
    Write-Host '  现在重新打开 App —— 只会起一个后端，端口 47822。' -ForegroundColor Green
}
