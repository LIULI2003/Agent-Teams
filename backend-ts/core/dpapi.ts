/**
 * DPAPI 解密（Windows）：数据库里每个 agent 的 api_key 是用当前用户凭据加密的
 * base64 blob（`AQAAANCM…`），Node 没有内置 DPAPI，这里用 PowerShell 的
 * `[System.Security.Cryptography.ProtectedData]::Unprotect` 批量解一次并缓存。
 *
 * 为什么批量：每个 key 起一次 PowerShell 约 300ms，4 个成员就是 1.2s；
 * 一次进程里解全部，冷启动只付一遍。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const cache = new Map<string, string>()
let loadedToken: string | null = null

interface DecryptInput {
  [agentId: string]: string
}

const PS_SCRIPT = `
param([string]$In, [string]$Out)
Add-Type -AssemblyName System.Security | Out-Null
$map = Get-Content -Raw -Path $In | ConvertFrom-Json
$result = @{}
foreach ($key in $map.PSObject.Properties.Name) {
  $b64 = $map.$key
  try {
    $bytes = [Convert]::FromBase64String($b64)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $result[$key] = [System.Text.Encoding]::UTF8.GetString($plain)
  } catch {
    $result[$key] = ""
  }
}
[System.IO.File]::WriteAllText($Out, ($result | ConvertTo-Json -Compress), [System.Text.Encoding]::UTF8)
`

/** 批量解密：入参 agentId → base64 blob；返回 agentId → 明文 key（解不出的为空串） */
export async function decryptKeys(blobs: DecryptInput): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = Object.keys(blobs)
  if (ids.length === 0) return out

  // 系统 temp 在受管环境里可能不可写（EPERM mkdtemp），统一放应用自己的数据目录
  const base = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'), 'Release/data/dpapi-tmp')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'at-dpapi-'))
  const inFile = join(dir, 'in.json')
  const outFile = join(dir, 'out.json')
  const psFile = join(dir, 'decrypt.ps1')
  writeFileSync(inFile, JSON.stringify(blobs), 'utf8')
  writeFileSync(psFile, PS_SCRIPT, 'utf8')

  try {
    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile, inFile, outFile],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let err = ''
      child.stderr?.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-2000)))
      child.on('exit', (code) =>
        code === 0 ? resolvePromise() : reject(new Error(`PowerShell 解密失败（${code}）：${err}`)),
      )
      child.on('error', (e) => reject(e))
    })
    // PowerShell 写出来带 UTF-8 BOM，JSON.parse 会炸，先剥掉
    const text = readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '')
    const raw = JSON.parse(text) as Record<string, string>
    for (const id of ids) out.set(id, raw[id] ?? '')
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 临时目录清理失败不影响解密结果 */
    }
  }
  return out
}

/**
 * 从数据库取全部 agent 的加密 key 并解密，结果按 agentId 缓存。
 * @param rows 数据库里的 {id, api_key} 列表
 * @param token 可选：数据版本标记，变化时重新解密
 */
export async function agentKeys(
  rows: Array<{ id: string; api_key?: string }>,
  token?: string,
): Promise<Map<string, string>> {
  if (loadedToken !== null && token !== undefined && token === loadedToken) return cache
  const blobs: DecryptInput = {}
  for (const r of rows) {
    const v = String(r.api_key ?? '')
    if (v.trim()) blobs[r.id] = v
  }
  const plain = await decryptKeys(blobs)
  cache.clear()
  for (const [id, key] of plain) cache.set(id, key)
  loadedToken = token ?? null
  return cache
}

/** 取单个 agent 的明文 key（已在缓存里则直接返回） */
export function cachedKey(agentId: string): string | undefined {
  return cache.get(agentId)
}

/** key 落库变了以后清缓存，避免继续用旧 key */
export function invalidateKeys(): void {
  cache.clear()
  loadedToken = null
}

const PS_PROTECT = `
param([string]$InFile, [string]$OutFile)
Add-Type -AssemblyName System.Security | Out-Null
$plain = [System.IO.File]::ReadAllText($InFile, [System.Text.Encoding]::UTF8)
$bytes = [System.Text.Encoding]::UTF8.GetBytes($plain)
$blob = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[System.IO.File]::WriteAllText($OutFile, [Convert]::ToBase64String($blob), [System.Text.Encoding]::ASCII)
`

/**
 * 用 DPAPI 加密一个明文 key，返回 base64 blob（`AQAAANCM…`），
 * 与 Rust 侧 `dpapi::protect` 同格式，两端可以互相解密。
 * 失败时返回 null，调用方决定是否退回明文（Rust 就是这么兜的）。
 */
export async function encryptKey(plain: string): Promise<string | null> {
  if (!plain) return null
  const base = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'), 'Release/data/dpapi-tmp')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'at-dpapi-enc-'))
  const inFile = join(dir, 'plain.txt')
  const outFile = join(dir, 'blob.txt')
  const psFile = join(dir, 'protect.ps1')
  writeFileSync(inFile, plain, 'utf8')
  writeFileSync(psFile, PS_PROTECT, 'utf8')
  try {
    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile, inFile, outFile],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let err = ''
      child.stderr?.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-2000)))
      child.on('exit', (code) =>
        code === 0 ? resolvePromise() : reject(new Error(`DPAPI 加密失败（${code}）：${err}`)),
      )
      child.on('error', (e) => reject(e))
    })
    const blob = readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
    return blob || null
  } catch {
    return null
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 临时目录清理失败不影响结果 */
    }
  }
}
