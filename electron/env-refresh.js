'use strict'

/**
 * 启动时从 Windows 注册表刷新 PATH / JAVA_HOME / MAVEN_HOME。
 *
 * 背景：桌面快捷方式启动的 Electron 继承 Explorer 的环境；如果用户在
 * Explorer 已经运行之后才装 Maven/JDK，Explorer 不一定刷新，App 里就
 * 看不到新工具。DSH 从终端启动时拿的是终端环境，所以不会遇到这个问题。
 *
 * 这里做的是“等价于新开一个终端”：以注册表的机器 PATH + 用户 PATH 为准，
 * 再把启动进程里额外的 PATH 项（终端里的临时路径）追加到后面。
 * 不扫描磁盘、不猜安装目录；注册表里没有的路径不会凭空出现。
 */

const { execFileSync } = require('node:child_process')

const MACHINE_ENV = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_ENV = 'HKCU\\Environment'

function regQuery(key, name) {
  try {
    const out = execFileSync('reg.exe', ['query', key, '/v', name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const want = String(name).toLowerCase()
    const line = String(out)
      .split(/\r?\n/)
      .find((l) => l.trim().toLowerCase().startsWith(want + ' '))
    if (!line) return ''
    const m = line.match(/\sREG_(?:EXPAND_)?SZ\s+(.+)$/i)
    return m ? m[1].trim() : ''
  } catch {
    return ''
  }
}

function expandEnv(value, env = process.env) {
  return String(value ?? '').replace(/%([^%]+)%/g, (_, name) => {
    const v = env[name] ?? env[String(name).toUpperCase()] ?? env[String(name).toLowerCase()]
    return v === undefined ? '' : String(v)
  })
}

function splitPath(value) {
  return String(value ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 主路径在前，补充路径里不重复的项追加到后面（Windows 不区分大小写） */
function mergePath(primary, secondary) {
  const out = []
  const seen = new Set()
  for (const p of [...primary, ...secondary]) {
    const key = p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

/**
 * @param {(msg: string) => void} [log]
 * @returns {{changed:boolean, pathEntries:number, vars:string[]}}
 */
function refreshWindowsEnv(log = () => {}) {
  if (process.platform !== 'win32') return { changed: false, pathEntries: 0, vars: [] }

  const refreshed = []
  // 先刷新变量，PATH 里的 %JAVA_HOME% 才能展开
  for (const name of ['JAVA_HOME', 'MAVEN_HOME', 'M2_HOME']) {
    const value = regQuery(USER_ENV, name) || regQuery(MACHINE_ENV, name)
    if (!value) continue
    const expanded = expandEnv(value)
    if (expanded && process.env[name] !== expanded) {
      process.env[name] = expanded
      refreshed.push(name)
    }
  }

  const machinePath = regQuery(MACHINE_ENV, 'Path')
  const userPath = regQuery(USER_ENV, 'Path')
  const inherited = process.env.PATH || ''
  const registryPath = mergePath(
    splitPath(expandEnv(machinePath)),
    splitPath(expandEnv(userPath)),
  )
  if (!registryPath.length) {
    return { changed: refreshed.length > 0, pathEntries: splitPath(inherited).length, vars: refreshed }
  }

  const merged = mergePath(registryPath, splitPath(inherited))
  const before = splitPath(inherited)
  const changed = merged.join(';').toLowerCase() !== before.join(';').toLowerCase()
  process.env.PATH = merged.join(';')
  if (changed) log(`[env-refresh] PATH ${before.length} -> ${merged.length} entries; vars=${refreshed.join(',') || '(none)'}`)
  return { changed: changed || refreshed.length > 0, pathEntries: merged.length, vars: refreshed }
}

module.exports = { refreshWindowsEnv, mergePath, splitPath, expandEnv }
