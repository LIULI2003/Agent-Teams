/**
 * 故障转移单测（core/failover.ts）
 *
 * 用法：node backend-ts/verify-failover.mjs
 *
 * 这段逻辑以前埋在 runMode() 里、只能靠"真挂一个网关"来验。搬出来之后可以直接
 * 用假 invoke 跑：谁失败、失败原因算不算网关故障、替补怎么挑、全挂时怎么说。
 */
import { createFailover } from './core/failover.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const members = [
  { id: 'm-lead', name: '负责人' },
  { id: 'm-a', name: 'kimi' },
  { id: 'm-b', name: 'GLM' },
]
const ok = (name) => ({ ok: true, text: `${name}-done` })
const gwFail = () => ({ ok: false, text: '', rawError: 'status=429 insufficient balance' })
const plainFail = () => ({ ok: false, text: '', rawError: '模型这一轮没有产出' })

// ── 1) 网关故障 → 自动换人接上 ──
{
  const fo = createFailover(members)
  const called = []
  // 负责人先上（和 runMode 一致），它的网关挂了 → 替补第一个是 kimi
  const out = await fo.failoverRun(members[0], async (t) => {
    called.push(t.name)
    return t.id === 'm-lead' ? gwFail() : ok(t.name)
  })
  check('网关故障后换人成功', out.reason === 'ok' && out.res.ok === true, JSON.stringify(out.reason))
  check('实际接手的是替补', out.actualOwner === 'kimi', String(out.actualOwner))
  check('按顺序尝试', JSON.stringify(called) === JSON.stringify(['负责人', 'kimi']), JSON.stringify(called))
  check('失败者进熔断名单', fo.failedMembers.has('m-lead'), JSON.stringify([...fo.failedMembers]))
  check('说明里带原因和替补名', out.note.includes('已改派') && out.note.includes('kimi'), out.note)
}

// ── 2) 非网关故障 → 不换人，如实报错 ──
{
  const fo = createFailover(members)
  const called = []
  const out = await fo.failoverRun(members[1], async (t) => {
    called.push(t.name)
    return plainFail()
  })
  check('非网关故障不换人', out.reason === 'not-gateway', out.reason)
  check('只调了一次', called.length === 1, JSON.stringify(called))
  check('没有拉黑任何人', fo.failedMembers.size === 0, JSON.stringify([...fo.failedMembers]))
}

// ── 3) 全员网关故障 → exhausted + 汇总说明 ──
{
  const fo = createFailover(members)
  const out = await fo.failoverRun(members[0], async () => gwFail())
  check('全挂时 reason=exhausted', out.reason === 'exhausted', out.reason)
  check('所有成员都被拉黑', fo.failedMembers.size === 3, JSON.stringify([...fo.failedMembers]))
  check('故障账本每人一条', fo.faultLedger.size === 3, String(fo.faultLedger.size))
  check('有给用户看的汇总', out.note.length > 0, out.note)
}

// ── 4) 熔断名单会被后续调用尊重（同一个 fo 实例）──
{
  const fo = createFailover(members)
  await fo.failoverRun(members[1], async (t) => (t.id === 'm-a' ? gwFail() : ok(t.name)))
  const called = []
  const out = await fo.failoverRun(members[1], async (t) => {
    called.push(t.name)
    return ok(t.name)
  })
  check('第二轮跳过已挂成员', !called.includes('kimi'), JSON.stringify(called))
  check('第二轮直接成功', out.reason === 'ok' && out.res.ok === true, out.reason)
}

// ── 5) extraBusy 避开正忙成员 ──
{
  const fo = createFailover(members)
  const called = []
  const busy = new Set(['GLM'])
  const out = await fo.failoverRun(
    members[1],
    async (t) => {
      called.push(t.name)
      return gwFail()
    },
    busy,
  )
  check('正忙成员不被挑中', !called.includes('GLM'), JSON.stringify(called))
  check('只剩负责人候选 → exhausted', out.reason === 'exhausted', out.reason)
}

console.log(`\n${failures === 0 ? '故障转移校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
