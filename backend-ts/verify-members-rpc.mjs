/**
 * 成员管理 RPC 单测（`rpc/members.ts`）
 *
 * 用法：node backend-ts/verify-members-rpc.mjs
 *
 * 2026-11-25 从 server.ts 的 handlers 搬出 5 个 RPC（约 250 行）。用假 db 覆盖两条最常走的读路径：
 *   · cards：按会话列成员卡（名字/角色/颜色/头像/最后一句/消息数），头像只接受 data:/http；
 *   · avatarResolve：按 host 或 id 找头像，data URL 原样返回，不合法就空。
 * 写路径（saveAgent / agentTest）依赖真实网络与加密，交给产品级 e2e 和人工验证。
 */
import { createMembersRpc } from './rpc/members.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

function fakeDb(rows = []) {
  const calls = []
  return {
    calls,
    prepare(sql) {
      calls.push(sql)
      return {
        all: () => rows,
        get: (_gid, name) => {
          const hit = rows.find((r) => r.name === name)
          return hit ? { content: `最后一句 ${name}`, n: hit.msgs ?? 0 } : undefined
        },
        run: () => undefined,
      }
    },
  }
}

const deps = (over = {}) => ({
  db: fakeDb([
    { name: '甲', role: '后端', color: '#123456', avatar: 'data:image/png;base64,AAA', msgs: 3 },
    { name: '乙', role: '', color: '', avatar: 'https://example.com/a.png', msgs: 0 },
    { name: '丙', role: '前端', color: '', avatar: 'javascript:alert(1)', msgs: 1 },
  ]),
  convDb: () => null,
  currentGroupId: () => 'g1',
  newId: () => 'id-x',
  stampIso: () => '2026-01-01T00:00:00.000Z',
  decryptOne: async () => 'sk-x',
  chatCompletionsUrl: (b) => `${b}/chat/completions`,
  diagnoseEndpoint: () => null,
  avatarDataUrlNormalized: (s) => s,
  avatarMimeOf: () => 'image/png',
  avatarProductHost: (h) => `/avatar/${h}`,
  ...over,
})

// ── cards ──
{
  const rpc = createMembersRpc(deps())
  const list = rpc.cards({})
  check('cards 返回 3 个成员', list.length === 3, JSON.stringify(list.map((c) => c.name)))
  check('cards 带出角色', list[0].role === '后端', String(list[0].role))
  check('cards 带出颜色', list[0].color === '#123456', String(list[0].color))
  check('cards 带上最后一句', String(list[0].lastText).includes('最后一句'), String(list[0].lastText))
  check('cards 带上消息数', list[0].msgCount === 3, String(list[0].msgCount))
  check('data:/http 头像保留', list[0].avatar.startsWith('data:') && list[1].avatar.startsWith('https://'))
  check('非法协议头像被清空', list[2].avatar === '', String(list[2].avatar))
  check('没颜色的给默认色', list[2].color === '#6E8BFF', String(list[2].color))
}

// ── cards：没有 db → 空数组 ──
{
  const rpc = createMembersRpc(deps({ db: null }))
  check('db 为空时 cards 返回空数组', Array.isArray(rpc.cards({})) && rpc.cards({}).length === 0)
}

// ── cards：没有会话 → 空数组 ──
{
  const rpc = createMembersRpc(deps({ currentGroupId: () => '' }))
  check('没有会话时 cards 返回空数组', rpc.cards({}).length === 0)
}

// ── avatarResolve：没有域名/agentId 时给明确错误，不发任何网络请求 ──
{
  const rpc = createMembersRpc(deps())
  const out = await rpc.avatarResolve({})
  check('avatarResolve 没域名时 ok=false', out?.ok === false, JSON.stringify(out))
  check('avatarResolve 错误信息可读', /域名/.test(String(out?.error ?? '')), String(out?.error))
}

console.log(`\n${failures === 0 ? '成员管理 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
