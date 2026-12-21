/**
 * 扩展工具验收：todo / goal / str_replace_editor / jobs / web_fetch / skill / schedule / present。
 *
 * 每个场景一轮（独立 sessionKey），模型（本地假网关）按提示词选对应工具；
 * 验证工具真的执行、结果回给模型、副作用落盘。
 *
 * 用法：node backend-ts/verify-dsh-tools-extra.mjs
 */
import { createServer } from 'node:http'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'tools-extra-work')
const DATA = join(ROOT, '.run', 'tools-extra-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
writeFileSync(join(WORK, 'present-me.txt'), 'present-body', 'utf8')

// 本地网页，给 web_fetch 用
const web = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html><body><h1>WEB-FETCH-OK</h1><p>local fetch target</p></body></html>')
})
await new Promise((r) => web.listen(0, '127.0.0.1', r))
const WEB_PORT = web.address().port

let callSeq = 0
const mock = await startMockLlm(async ({ messages, tools, toolCall, send, end }) => {
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
  const toolResults = messages.filter((m) => m.role === 'tool').length
  const call = (name, args) => {
    callSeq += 1
    toolCall(name, args, `call_${callSeq}`)
  }
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  const isGoal = userText.includes('GOAL')
  const isSchedule = userText.includes('SCHEDULE')

  if (userText.includes('TODO')) {
    if (toolResults === 0) call('todo_write', { todos: [{ content: '写验收', status: 'in_progress' }] })
  } else if (isGoal) {
    if (toolResults === 0) call('create_goal', { objective: '完成工具接入验收' })
    else if (toolResults === 1) call('get_goal', {})
    else finish('goal-ok')
  } else if (userText.includes('STRREPLACE')) {
    if (toolResults === 0) {
      call('str_replace_editor', {
        command: 'create',
        path: join(WORK, 'tool.txt'),
        file_text: 'str-replace-body',
      })
    }
  } else if (userText.includes('JOBLIST')) {
    if (toolResults === 0) call('job_list', {})
  } else if (userText.includes('JOBOUT')) {
    // 后台命令 + 输出增量：命令先吐一行、睡 600ms 再吐一行；
    // 模型这边故意晚 900ms 才收尾，让 job 的 output 事件在**本轮还活着**时到达。
    if (toolResults === 0) {
      call('pwsh', {
        command: 'Write-Output JOB-HELLO; Start-Sleep -Milliseconds 600; Write-Output JOB-DONE',
        description: '验收后台任务输出',
        run_in_background: true,
      })
    } else {
      // PowerShell 启动本身就要几百毫秒：留够时间让 job 跑完、settled 事件在本轮内到达。
      await new Promise((r) => setTimeout(r, 3500))
      finish('jobout-ok')
    }
  } else if (userText.includes('WEBFETCH')) {
    if (toolResults === 0) call('web_fetch', { url: `http://127.0.0.1:${WEB_PORT}/` })
  } else if (userText.includes('SKILL')) {
    if (toolResults === 0) call('skill', { name: 'agentteams-fullstack' })
  } else if (isSchedule) {
    if (toolResults === 0) {
      call('schedule_create', {
        title: '工具接入验收提醒',
        prompt: '这是一条验收提醒',
        rrule: SCHEDULE_RRULE,
        target: 'this_session',
      })
    } else if (toolResults === 1) call('schedule_list', {})
    else finish('schedule-ok')
  } else if (userText.includes('PRESENT')) {
    if (toolResults === 0) {
      call('present', { files: [{ path: 'present-me.txt', description: '验收文件' }] })
    }
  } else {
    finish('plain')
  }

  // GOAL / SCHEDULE / JOBOUT 自己收尾，其余在工具结果回来后回一句话
  if (!isGoal && !isSchedule && !userText.includes('JOBOUT') && toolResults >= 1) {
    if (userText.includes('TODO')) finish('todo-ok')
    else if (userText.includes('STRREPLACE')) finish('str-ok')
    else if (userText.includes('JOBLIST')) finish('job-ok')
    else if (userText.includes('WEBFETCH')) finish('web-ok')
    else if (userText.includes('SKILL')) finish('skill-ok')
    else if (userText.includes('PRESENT')) finish('present-ok')
  }

  send({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 3 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({
  dataRoot: DATA,
  features: ['subagent', 'resilience', 'tools', 'goal', 'skill', 'schedule'],
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 排期用例必须用「未来」时间：写死日期过几天就会被 not_future 拒掉。
const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)
const ymd = `${tomorrow.getFullYear()}${String(tomorrow.getMonth() + 1).padStart(2, '0')}${String(tomorrow.getDate()).padStart(2, '0')}`
const SCHEDULE_RRULE = `DTSTART;TZID=Asia/Hong_Kong:${ymd}T090000\nRRULE:FREQ=DAILY;COUNT=1`

const scenarios = [
  { key: 'todo', prompt: 'TODO：列一下计划' },
  { key: 'goal', prompt: 'GOAL：创建并查询目标' },
  { key: 'strreplace', prompt: 'STRREPLACE：创建文件' },
  { key: 'joblist', prompt: 'JOBLIST：看看后台任务' },
  { key: 'jobout', prompt: 'JOBOUT：起一个后台任务并看输出' },
  { key: 'webfetch', prompt: 'WEBFETCH：抓一下本地页面' },
  { key: 'skill', prompt: 'SKILL：加载全栈技能' },
  { key: 'schedule', prompt: 'SCHEDULE：建一个提醒' },
  { key: 'present', prompt: 'PRESENT：交付文件' },
]

const outcomes = {}
for (const s of scenarios) {
  const events = []
  const updates = []
  const result = await runDshTurn({
    sessionKey: `tools-${s.key}`,
    member: { id: 'm', name: '工具验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
    workspace: WORK,
    prompt: s.prompt,
    maxTokens: 512,
    onTool: (name, args, text, ms, ok) => events.push({ name, args, text, ok }),
    // 后台 job 的增量输出（2026-11-26）：命令跑着的时候也要能拿到日志
    onToolUpdate: (u) => updates.push(u),
  })
  outcomes[s.key] = { result, events, updates }
  check(`${s.key}: turn ok`, result.ok, result.rawError ?? '')
  check(`${s.key}: 至少一次工具调用`, events.length >= 1, JSON.stringify(events))
  check(`${s.key}: 工具成功`, events[0]?.ok === true, JSON.stringify(events[0] ?? null))
}

check('todo 工具返回清单状态', String(outcomes.todo.events[0]?.text ?? '').includes('todo list'), JSON.stringify(outcomes.todo.events[0] ?? null))
check('goal 创建 + 查询链路', outcomes.goal.events.length >= 2 && String(outcomes.goal.events[1]?.text ?? '').includes('完成工具接入验收'), JSON.stringify(outcomes.goal.events))
check('str_replace_editor 文件落盘', existsSync(join(WORK, 'tool.txt')) && readFileSync(join(WORK, 'tool.txt'), 'utf8') === 'str-replace-body')
check('job_list 返回', outcomes.joblist.events[0]?.ok === true)
// 2026-11-26：后台 job 的 output ring 要能增量读出来（Maven 跑 3 分钟不能没日志）
const jobOut = outcomes.jobout.updates
const jobOutText = jobOut.map((u) => String(u.text ?? '')).join('')
check('jobout: 收到了后台 job 的增量输出', jobOut.length >= 1, JSON.stringify(jobOut).slice(0, 300))
check('jobout: 增量里带第一行日志', jobOutText.includes('JOB-HELLO'), JSON.stringify(jobOutText.slice(0, 200)))
check('jobout: 有终态回调（done）', jobOut.some((u) => u.done === true), JSON.stringify(jobOut.map((u) => ({ text: String(u.text ?? '').slice(0, 40), done: u.done, ok: u.ok }))))
check('web_fetch 抓到本地页面', String(outcomes.webfetch.events[0]?.text ?? '').includes('WEB-FETCH-OK'), JSON.stringify(outcomes.webfetch.events[0] ?? null))
check('skill 加载到产品技能', String(outcomes.skill.events[0]?.text ?? '').includes('Agent Teams'), JSON.stringify(String(outcomes.skill.events[0]?.text ?? '').slice(0, 200)))
check('schedule_create + list', outcomes.schedule.events.length >= 2 && String(outcomes.schedule.events[1]?.text ?? '').includes('工具接入验收提醒'), JSON.stringify(outcomes.schedule.events))
check('present 成功', outcomes.present.events[0]?.ok === true, JSON.stringify(outcomes.present.events[0] ?? null))

await rt.dispose()
await mock.close()
web.close()
console.log(`\n${failures === 0 ? '扩展工具验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
