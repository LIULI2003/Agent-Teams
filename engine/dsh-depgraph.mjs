/**
 * DSH 运行时依赖图 + 抄写顺序（2026-11-22）
 *
 * 目的：把 6 大类 / 144 个子包 / 35.8 万行按**真实依赖顺序**排出来，
 * 否则抄到一半就会发现"这个包依赖那个还没抄的包"。
 *
 * 输出：
 *   1. 分层拓扑序（每层内的包互相不依赖，可以并行抄）
 *   2. 循环依赖（有的话单独列出——它们必须一起抄）
 *   3. 外部 npm 依赖清单（抄之前要先装）
 *
 * 用法：node engine/dsh-depgraph.mjs [--json]
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')

/** 要抄的 6 大类（用户指定：模型怎么工作相关的全部） */
const GROUPS = {
  llm: ['llm'],
  core: ['core'],
  // interaction：斜杠命令 / 审批 / 问用户 —— 模型干活时要用
  interaction: ['interaction'],
  // credentials：API key 的存取（llm-pi-ai 要用）
  credentials: ['credentials'],
  // identity：匿名用户 id（遥测用，llm-deepseek 的 host.js 要它）
  identity: ['identity'],
  // test-support：测试基础设施（llm-replay 录制回放 / session-snapshot 快照断言 /
  // mock-server）—— 用户要求把验证覆盖率提到 100%，这是唯一可行的路径
  testing: ['test-support'],
  // boot：profile 加载器（app-boot）—— 很多包的测试要它
  boot: ['boot'],
  // 其他运行时层（测试引用它们，不抄就跑不了测试）
  'ptc-runtime': ['ptc-runtime'],
  sdk: ['sdk'],
  host: ['host'],
  web: ['web'],
  ssh: ['ssh'],
  acp: ['acp'],
  bundle: ['bundle'],
  deliverables: ['deliverables'],
  workspace: ['workspace'],
  preset: ['preset'],
  settings: ['settings'],
  api: ['api'],
  session: ['session', 'session-query', 'context', 'compaction'],
  tools: ['shell', 'fs', 'terminal', 'mcp', 'jobs', 'schedule', 'lsp'],
  orchestration: ['subagent', 'workflow', 'goal', 'todo', 'plan', 'skill'],
  // attachment（附件/图片，llm 真依赖它）和 typert（类型协议运行时，llm 用它的
  // Remote 类）本来不在 6 大类里，但第 2 层抄 llm 时暴露出来是真依赖，补进来。
  runtime: ['sandbox', 'subprocess', 'storage', 'spill', 'util', 'attachment', 'typert'],
}

/** 扫出一个包的 package.json 里的 @deepseek-ai/* 依赖 + 外部 npm 依赖 */
function readPkg(dir) {
  const p = join(dir, 'package.json')
  if (!existsSync(p)) return null
  let j
  try {
    j = JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
  const deps = { ...(j.dependencies ?? {}), ...(j.peerDependencies ?? {}) }
  const internal = []
  const external = []
  for (const k of Object.keys(deps)) {
    if (k.startsWith('@deepseek-ai/')) internal.push(k)
    else external.push(k)
  }
  return { name: j.name, internal, external, dir }
}

/** 收集所有要抄的包 */
const wanted = [] // { key, group, name, dir }
for (const [group, tops] of Object.entries(GROUPS)) {
  for (const top of tops) {
    const topDir = join(PKGS, top)
    if (!existsSync(topDir)) continue
    for (const e of readdirSync(topDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const dir = join(topDir, e.name)
      const info = readPkg(dir)
      if (!info) continue
      wanted.push({ key: `${top}/${e.name}`, group, name: info.name, dir, info })
    }
  }
}

// 建立 name → key 索引（同一个包名可能出现在多个目录，取第一个）
const byName = new Map()
for (const w of wanted) if (!byName.has(w.name)) byName.set(w.name, w)

// 统计每个包的代码行数（用来估算工作量）
function linesOf(dir) {
  let n = 0
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name)
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'tests' || e.name === 'fixtures') continue
        walk(f)
        continue
      }
      if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) {
        n += readFileSync(f, 'utf8').split('\n').length
      }
    }
  }
  try {
    walk(join(dir, 'src'))
  } catch {
    /* 没有 src */
  }
  return n
}

for (const w of wanted) w.lines = linesOf(w.dir)

// ── 依赖图（只保留在 wanted 里的边）──────────────────────────────────
const edges = new Map() // key → Set(depKey)
for (const w of wanted) {
  const set = new Set()
  for (const dep of w.info.internal) {
    const target = byName.get(dep)
    if (target && target.key !== w.key) set.add(target.key)
  }
  edges.set(w.key, set)
}

// ── 找循环依赖（Tarjan SCC）────────────────────────────────────────────
function findSCC() {
  let idx = 0
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const sccs = []
  const strongconnect = (v) => {
    index.set(v, idx)
    low.set(v, idx)
    idx++
    stack.push(v)
    onStack.add(v)
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        strongconnect(w)
        low.set(v, Math.min(low.get(v), low.get(w)))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)))
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = []
      let w
      do {
        w = stack.pop()
        onStack.delete(w)
        comp.push(w)
      } while (w !== v)
      if (comp.length > 1) sccs.push(comp)
    }
  }
  for (const w of wanted) if (!index.has(w.key)) strongconnect(w.key)
  return sccs
}

// ── 分层拓扑序 ─────────────────────────────────────────────────────────
function layers() {
  const remaining = new Set(wanted.map((w) => w.key))
  const out = []
  let guard = 0
  while (remaining.size && guard++ < 100) {
    const layer = []
    for (const k of remaining) {
      const deps = [...(edges.get(k) ?? [])].filter((d) => remaining.has(d))
      if (deps.length === 0) layer.push(k)
    }
    if (!layer.length) break // 剩下的都在环里
    out.push(layer)
    for (const k of layer) remaining.delete(k)
  }
  return { layers: out, stuck: [...remaining] }
}

const sccs = findSCC()
const { layers: lay, stuck } = layers()
const lineOf = new Map(wanted.map((w) => [w.key, w.lines]))

const externalAll = new Map()
for (const w of wanted) for (const e of w.info.external) externalAll.set(e, (externalAll.get(e) ?? 0) + 1)

const total = wanted.reduce((a, w) => a + w.lines, 0)

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify(
      {
        total,
        packages: wanted.length,
        layers: lay.map((l) => l.map((k) => ({ key: k, lines: lineOf.get(k) }))),
        cycles: sccs,
        stuck,
        external: [...externalAll.entries()].map(([n, c]) => ({ name: n, usedBy: c })),
      },
      null,
      2,
    ),
  )
} else {
  console.log(`════════ 要抄的总量 ════════`)
  console.log(`  包: ${wanted.length}`)
  console.log(`  行: ${total.toLocaleString()}`)
  console.log(`\n════════ 分层拓扑序（共 ${lay.length} 层）════════`)
  lay.forEach((l, i) => {
    const n = l.reduce((a, k) => a + lineOf.get(k), 0)
    console.log(`  第 ${i + 1} 层: ${l.length} 个包 / ${n.toLocaleString()} 行`)
    const sorted = [...l].sort((a, b) => lineOf.get(b) - lineOf.get(a))
    for (const k of sorted.slice(0, 8)) console.log(`      ${k.padEnd(38)} ${String(lineOf.get(k)).padStart(6)}`)
    if (sorted.length > 8) console.log(`      …还有 ${sorted.length - 8} 个`)
  })
  if (stuck.length) {
    console.log(`\n════════ 卡在环里（${stuck.length} 个）════════`)
    for (const k of stuck) console.log(`  ${k}  ${lineOf.get(k)} 行`)
  }
  console.log(`\n════════ 循环依赖（${sccs.length} 组，必须整组一起抄）════════`)
  sccs.forEach((c, i) => {
    console.log(`  组 ${i + 1}（${c.length} 个）: ${c.join(' ⇄ ')}`)
  })
  console.log(`\n════════ 外部 npm 依赖（${externalAll.size} 个，抄之前要装）════════`)
  ;[...externalAll.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([n, c]) => console.log(`  ${n.padEnd(44)} 被 ${c} 个包使用`))
}
