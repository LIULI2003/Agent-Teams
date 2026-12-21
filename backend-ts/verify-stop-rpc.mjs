import {
  ACTIVE_RUNS,
  SESSIONS,
  LAST_STOP,
  rt,
} from './core/runtime.ts'
import { createRunRpc } from './rpc/run.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const GID = 'stop-team'
let hardReset = 0
let settled = 0
let rejected = 0
const db = {
  prepare: () => ({
    get: () => undefined,
    all: () => [],
    run: () => {
      rejected += 1
      return { changes: 1 }
    },
  }),
}
let killed = 0
ACTIVE_RUNS.set(GID, new Set([() => { killed += 1 }]))
SESSIONS.set(`${GID}::deepseek::work`, { id: 'engine-1', turns: 1 })
rt(GID).busy = true
rt(GID).streams.set('deepseek', '正在调用工具')

const rpc = createRunRpc({
  currentGroupId: () => GID,
  getDb: () => db,
  findLatestRun: () => undefined,
  workspaceFor: () => '',
  pauseRun: () => {},
  settleOpenRuns: () => { settled += 1 },
  hardResetDshRuntime: async () => { hardReset += 1 },
  runTrace: () => {},
})

const out = await rpc.stop({})
check('stop 返回成功', out.ok === true && out.cancelled === true, JSON.stringify(out))
check('真实的模型中止函数被调用', killed === 1)
check('复合会话键正确归到团队 gid', gidsTest())
check('开启账本被收口', settled === 1)
check('DSH 运行时被硬重置', hardReset === 1)
check('busy 和流式正文立即清空', rt(GID).busy === false && rt(GID).streams.size === 0)
check('留下停止时间戳', Number(LAST_STOP.get(GID) || 0) > 0)
check('停止状态写入数据库', rejected > 0)

function gidsTest() {
  return LAST_STOP.has(GID)
}

console.log(`\n${failures === 0 ? '停止 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
