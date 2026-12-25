/**
 * Electron IPC 契约检查
 *
 * 用法：node backend-ts/verify-electron-ipc.mjs
 *
 * 起因（2026-11-25）：UI 里删了用法、`electron/main.js` 里还留着 handler。
 * 一天之内就抓出三个死通道：`skills:list`（78 行扫盘逻辑）、`fs:openPath`、`at:bridge`。
 *
 * 三条检查：
 *   1. `preload.js` 里 `ipcRenderer.invoke("x")` 的每个 x，`main.js` 里必须有 `ipcMain.handle("x")`；
 *   2. `main.js` 里每个 `ipcMain.handle("x")`，`preload.js` 必须有对应暴露 —— 否则是死 handler；
 *   3. `preload.js` 暴露给前端的每个方法，`ui-react/src` 里必须有人用 —— 否则是死暴露。
 *
 * 第 3 条允许少量例外（名字太通用、静态匹配不可靠），名单在 GENERIC 里，**只许变短**。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8')
const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8')

// ── main.js 注册的通道 ──
const handled = new Set()
for (const m of mainSrc.matchAll(/ipcMain\.handle\(\s*["']([^"']+)["']/g)) handled.add(m[1])

// ── preload 里 invoke 的通道 ──
const invoked = new Set()
for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)) invoked.add(m[1])

/**
 * 解析 preload 暴露的结构：key = "命名空间.方法"（根级方法就只有 "方法"），value = 通道。
 *
 * 为什么不用一条正则：不同命名空间允许同名方法。2026-12-22 接调试器时，
 * `lsp.connect` 和 `dap.connect` 两个 "connect" 互相覆盖 ——
 * 覆盖后 lsp:connect 被误判成"注册了但前端调不到"，
 * dap:connect 被误判成"preload 调了但 main 没注册"。
 * 所以这里按对象字面量的嵌套层级来解析，命名空间不丢。
 */
function parseExposed(src) {
  const out = new Map()
  const start = src.indexOf('exposeInMainWorld(')
  if (start < 0) return out
  const open = src.indexOf('{', start)
  if (open < 0) return out
  let depth = 0
  let close = -1
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) {
        close = i
        break
      }
    }
  }
  if (close < 0) return out

  /** 把一段对象字面量的内容按顶层逗号切成 [键, 值] */
  const splitProps = (body) => {
    // 先去掉整行注释 —— 否则注释会粘在属性前面，键名就匹配不上了
    const cleaned = body.replace(/^[ \t]*\/\/.*$/gm, '')
    const parts = []
    let d = 0
    let begin = 0
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i]
      if (ch === '{' || ch === '(' || ch === '[') d++
      else if (ch === '}' || ch === ')' || ch === ']') d--
      else if (ch === ',' && d === 0) {
        parts.push(cleaned.slice(begin, i))
        begin = i + 1
      }
    }
    parts.push(cleaned.slice(begin))
    const props = []
    for (const p of parts) {
      const t = p.trim()
      if (!t) continue
      const m = t.match(/^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]*)$/)
      if (m) props.push([m[1], m[2]])
    }
    return props
  }

  const channelOf = (value) => {
    const m = value.match(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/)
    return m ? m[1] : null
  }

  for (const [key, value] of splitProps(src.slice(open + 1, close))) {
    const v = value.trim()
    if (v.startsWith('{')) {
      // 命名空间：里面每一项才是方法
      const inner = v.slice(1, v.lastIndexOf('}'))
      for (const [name, mv] of splitProps(inner)) {
        const chan = channelOf(mv)
        if (chan) out.set(`${key}.${name}`, chan)
      }
    } else {
      const chan = channelOf(v)
      if (chan) out.set(key, chan)
    }
  }
  return out
}

const exposed = parseExposed(preloadSrc)

check('解析出了 IPC 通道', handled.size > 5 && invoked.size > 5, `main ${handled.size} / preload ${invoked.size}`)

// ── 1) preload 调的通道 main 必须有 ──
const missingInMain = [...invoked].filter((c) => !handled.has(c))
check('preload 调的通道 main 都注册了', missingInMain.length === 0, missingInMain.join(', '))

// ── 2) main 注册的通道 preload 必须有对应暴露（否则前端根本调不到）──
const exposedChannels = new Set(exposed.values())
const deadHandlers = [...handled].filter((c) => !exposedChannels.has(c) && c !== 'at:invoke')
check('没有"注册了但前端调不到"的 handler', deadHandlers.length === 0, deadHandlers.join(', '))

// ── 3) preload 暴露的方法前端有人用 ──
const uiFiles = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(jsx|js)$/.test(e.name)) uiFiles.push(p)
  }
}
walk(path.join(ROOT, 'ui-react/src'))
const uiSrc = uiFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n')

// 名字太通用、静态匹配不可靠的：只做提示，不判失败
const GENERIC = new Set(['invoke', 'state', 'close', 'reveal'])

// 键是 "命名空间.方法"，但静态匹配按方法名找 —— 前端常常把命名空间整体取出来
// （const api = window.agentTeams?.fs），再 api.pickFolder()，不按点号连着写。
const bareName = (key) => (key.includes('.') ? key.slice(key.indexOf('.') + 1) : key)

const unused = [...exposed.keys()].filter((key) => !new RegExp(`\\b${bareName(key)}\\b`).test(uiSrc))
const unusedStrict = unused.filter((n) => !GENERIC.has(bareName(n)))
check('preload 暴露的方法前端都在用', unusedStrict.length === 0, `没人调：${unusedStrict.join(', ')}`)
if (unused.filter((n) => GENERIC.has(bareName(n))).length) {
  console.log(
    `  （通用名未判定，可能是误报：${unused.filter((n) => GENERIC.has(bareName(n))).join(', ')}）`,
  )
}

console.log(`\nmain 注册 ${handled.size} 个通道 / preload 暴露 ${exposed.size} 个方法`)
console.log(`${failures === 0 ? 'Electron IPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
