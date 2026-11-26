/**
 * 斜杠命令 RPC 测试（`rpc/slash.ts`）
 *
 * 用法：node backend-ts/verify-slash-rpc.mjs
 *
 * 2026-11-25 从 server.ts 的 handlers 搬出来时，`/model` 那条分支差点带着一个
 * **"给常量赋值"** 的运行时错误溜过去（`modelOverride` 原本是模块级 let，被我当常量注入）。
 * 这组断言专门盯这类问题：每条分支都真的调一次。
 */
import { createSlashRpc } from './rpc/slash.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const GID = 'g1'
const settings = new Map()
let modelOverride = null

function fakeDb() {
  return {
    prepare(sql) {
      return {
        get: () => {
          if (sql.includes('FROM groups')) return { name: '测试组', kind: 'team', ws: '/ws' }
          if (sql.includes('COUNT(*) AS n FROM messages')) return { n: 3 }
          return undefined
        },
        all: () => (sql.includes('FROM agents') ? [{ m: 'gpt-4o' }, { m: 'deepseek-chat' }] : []),
        run: () => ({ changes: 2 }),
      }
    },
  }
}

const rpc = createSlashRpc({
  db: fakeDb(),
  convDb: () => null,
  currentGroupId: () => GID,
  PRESET_MODELS: ['glm-5', 'qwen-max'],
  getModelOverride: () => modelOverride,
  setModelOverride: (v) => {
    modelOverride = v
  },
  resolvedPerm: () => 'workspace-write',
  readSlashHelp: () => '可用命令：/help /status /cost /model /permissions /clear',
  readSlashSpecs: () => [
    { name: 'model', aliases: ['m'], desc: '切换模型' },
    { name: 'help', aliases: ['?'], desc: '帮助' },
    { name: 'clear', aliases: [], desc: '清空' },
  ],
  levenshtein: (a, b) => {
    // 简易编辑距离（够测试用）
    const m = a.length
    const n = b.length
    const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)])
    for (let j = 0; j <= n; j++) d[0][j] = j
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      }
    }
    return d[m][n]
  },
  scalar: (sql) => (sql.includes('agents') ? '7' : '1234'),
  setSetting: (k, v) => settings.set(k, v),
})

// ── /help /status /cost ──
{
  const help = rpc.slashRun({ command: '/help' })
  check('/help 返回文本', help?.kind === 'text' && String(help.text).includes('可用命令'), JSON.stringify(help).slice(0, 80))

  const st = rpc.slashRun({ command: '/status' })
  check('/status 带组名', String(st.text).includes('测试组'), String(st.text).slice(0, 80))
  check('/status 带消息数', String(st.text).includes('3 条'), String(st.text).slice(0, 90))

  const cost = rpc.slashRun({ command: '/cost' })
  check('/cost 返回累计 token', String(cost.text).includes('1234'), String(cost.text))
}

// ── /model：列表 + 切换（这一条是"给常量赋值"事故的现场）──
{
  const list = rpc.slashRun({ command: '/model' })
  check('/model 无参返回列表', list?.kind === 'list' && Array.isArray(list.items), JSON.stringify(list).slice(0, 80))
  check('列表含库里已有的模型', list.items.includes('gpt-4o'), JSON.stringify(list.items))
  check('列表含预设模型', list.items.includes('glm-5'), JSON.stringify(list.items))

  const set = rpc.slashRun({ command: '/model glm-5' })
  check('/model <name> 不抛异常', set?.ok === true, JSON.stringify(set).slice(0, 80))
  check('/model <name> 真的改了状态', modelOverride === 'glm-5', String(modelOverride))
}

// ── /permissions：读 + 写 settings ──
{
  const read = rpc.slashRun({ command: '/permissions' })
  check('/permissions 读当前值', String(read.text).includes('workspace-write'), String(read.text))
  rpc.slashRun({ command: '/permissions read-only' })
  check('/permissions <v> 写了 settings', settings.get(`perm.${GID}`) === 'read-only', String(settings.get(`perm.${GID}`)))
}

// ── /clear ──
{
  const out = rpc.slashRun({ command: '/clear' })
  check('/clear 返回删除条数', String(out.text).includes('2'), String(out.text))
}

// ── 未知命令：给出可用清单，不抛 ──
{
  const out = rpc.slashRun({ command: '/deploy' })
  check('未知命令返回 unsupported', out?.ok === false && out.kind === 'unsupported', JSON.stringify(out).slice(0, 80))
  check('未知命令提示可用命令', String(out.text).includes('/help'), String(out.text).slice(0, 90))
}

// ── slashSuggest：补全与排序 ──
{
  check('空前缀返回空', rpc.slashSuggest({ prefix: '/' }).items.length === 0)
  const m = rpc.slashSuggest({ prefix: '/mo' })
  check('前缀命中 /model', m.items.includes('/model'), JSON.stringify(m.items))
  const all = rpc.slashSuggest({ prefix: '/modle' })
  check('拼错也能补出来（编辑距离）', all.items.includes('/model'), JSON.stringify(all.items))
  check('最多 12 条', rpc.slashSuggest({ prefix: '/' }).items.length <= 12)
}

console.log(`\n${failures === 0 ? '斜杠命令 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
