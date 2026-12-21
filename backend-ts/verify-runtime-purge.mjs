import {
  ACTIVE_RUNS,
  ENGINE_SEEN,
  LAST_STOP,
  RUN_PAUSE,
  SESSIONS,
  purgeRuntimeForTeam,
  rt,
} from './core/runtime.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const GID = 'team-reset'
const OTHER = 'team-keep'

const old = rt(GID)
old.busy = true
old.streams.set('deepseek', '正在调用工具')
old.steps.push({ agent: 'deepseek', name: 'read', label: '读取', target: 'a.ts', args: '', ok: null, ms: 0, ts: '' })
let killed = 0
ACTIVE_RUNS.set(GID, new Set([() => { killed += 1 }]))
SESSIONS.set(`${GID}::deepseek::work`, { id: 'engine-1', turns: 3 })
ENGINE_SEEN.add(`${GID}|conv-1|deepseek|w`)
RUN_PAUSE.add(GID)

const kept = rt(OTHER)
kept.busy = true
SESSIONS.set(`${OTHER}::deepseek::work`, { id: 'engine-2', turns: 2 })

const n = purgeRuntimeForTeam(GID)
const fresh = rt(GID)

check('解绑会中止正在运行的模型调用', n === 1 && killed === 1)
check('重新读取运行态时 busy=false', fresh.busy === false)
check('流式正文已清空', fresh.streams.size === 0)
check('工具步骤已清空', fresh.steps.length === 0)
check('引擎会话已移除', !SESSIONS.has(`${GID}::deepseek::work`))
check('引擎补灌标记已移除', !ENGINE_SEEN.has(`${GID}|conv-1|deepseek|w`))
check('暂停标记已移除', !RUN_PAUSE.has(GID))
check('留下停止时间戳阻止旧异步轮次继续', Number(LAST_STOP.get(GID) || 0) > 0)
check('其他团队运行态不受影响', rt(OTHER).busy === true && SESSIONS.has(`${OTHER}::deepseek::work`))

console.log(`\n${failures === 0 ? '团队运行态清理校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
