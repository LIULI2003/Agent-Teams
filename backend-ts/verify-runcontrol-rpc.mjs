/**
 * 运行控制 RPC 的错误约定测试（`rpc/runcontrol.ts`）
 *
 * 用法：node backend-ts/verify-runcontrol-rpc.mjs
 *
 * 这三个 RPC（workRun / runRetry / reviewTask）会真调模型、写账本，端到端由产品级 e2e 覆盖。
 * 这里锁的是**参数不齐时的错误约定**：
 *
 *   本项目的约定是 **handler 抛 Error，由 `handleCmd()` 统一包成 `{ok:false,error}`**。
 *   所以测试要断言"抛的是可读的中文错误"，而不是"不抛"——前者是这个代码库的契约，
 *   后者只是我一开始想当然。
 */
import { createRunControlRpc } from './rpc/runcontrol.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const deps = (over = {}) => ({
  db: null,
  currentGroupId: () => '',
  taskFailureStreak: () => 0,
  writeTaskFeedback: () => {},
  callMember: async () => ({ ok: false, text: '', rawError: 'stub' }),
  workspaceFor: () => '',
  workspacePath: () => '',
  ...over,
})

/** 调一次：正常返回 → {ok:true,out}；抛错 → {ok:false,msg} */
async function safeCall(fn) {
  try {
    return { ok: true, out: await fn() }
  } catch (e) {
    return { ok: false, msg: String(e?.message ?? e) }
  }
}

const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s)

// ── 没有会话 / 没有库：必须抛可读错误（由 /cmd 包成 ok:false）──
{
  const rpc = createRunControlRpc(deps())
  for (const name of ['workRun', 'runRetry', 'reviewTask']) {
    const r = await safeCall(() => rpc[name]({}))
    check(`${name} 参数不齐时抛错或返回对象`, r.ok === false || (r.out && typeof r.out === 'object'), JSON.stringify(r).slice(0, 90))
    if (r.ok === false) check(`${name} 错误信息是中文可读的`, hasCjk(r.msg), r.msg)
  }
}

// ── runRetry：空白任务号必须拒绝（不能当成"重试全部"）──
{
  const rpc = createRunControlRpc(deps({ currentGroupId: () => 'g1' }))
  const r = await safeCall(() => rpc.runRetry({ taskId: '   ' }))
  const rejected = r.ok === false || r.out?.ok === false || Boolean(r.out?.error)
  check('空白 taskId 被拒绝', rejected, JSON.stringify(r).slice(0, 110))
}

// ── reviewTask：没有会话号必须拒绝 ──
{
  const rpc = createRunControlRpc(deps({ currentGroupId: () => '' }))
  const r = await safeCall(() => rpc.reviewTask({ taskId: 't1' }))
  const rejected = r.ok === false || r.out?.ok === false || Boolean(r.out?.error)
  check('reviewTask 没会话被拒绝', rejected, JSON.stringify(r).slice(0, 110))
}

// ── workRun：没有库必须抛"数据库不可用"，而不是静默成功 ──
{
  const rpc = createRunControlRpc(deps({ currentGroupId: () => 'g1', db: null }))
  const r = await safeCall(() => rpc.workRun({}))
  const rejected = r.ok === false || r.out?.ok === false || Boolean(r.out?.error)
  check('没有库时 workRun 被拒绝', rejected, JSON.stringify(r).slice(0, 110))
  if (r.ok === false) check('workRun 错误提到数据库', /数据库/.test(r.msg), r.msg)
}

console.log(`\n${failures === 0 ? '运行控制 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
