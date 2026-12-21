/**
 * CLI-first 澄清问答回归（M2）：成员 CLI 提问 → 投负责人 inbox → 答案回传 → 重启。
 *
 * 用假 CLI 验证 §7 的问答协议数据流（编排器的「重启」动作由重跑一轮 CLI 模拟）。
 *
 * 用法：node backend-ts/verify-cli-team-question.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendInbox,
  collectOutcome,
  readAnswerFor,
  readInbox,
  routeQuestion,
  writeTask,
} from './core/mailbox.ts'
import { parseMemberCliConfig, runMemberCliTurn } from './capability/memberCli.ts'
import { runTaskGraph } from './core/orchestrator.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const workspace = mkdtempSync(join(tmpdir(), 'at-cli-question-ws-'))
const bin = mkdtempSync(join(tmpdir(), 'at-cli-question-bin-'))
const fakeCli = join(bin, 'fake-question-cli.mjs')
writeFileSync(
  fakeCli,
  [
    "import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'",
    "import { dirname, join } from 'node:path'",
    "const cwd = process.cwd()",
    "const taskId = process.env.AT_TASK_ID || ''",
    "const taskFile = join(cwd, '.agentteams', 'team', 'tasks', taskId + '.json')",
    "const outboxFile = join(cwd, '.agentteams', 'team', 'outbox', taskId + '.json')",
    "let input = ''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data', (c) => { input += c })",
    "process.stdin.on('end', () => {",
    "  let task",
    "  try { task = JSON.parse(readFileSync(taskFile, 'utf8')) } catch { process.exit(2) }",
    "  const deliverable = Array.isArray(task.deliverable) ? task.deliverable : []",
    "  let outbox",
    "  if (input.includes('ASK_QUESTION')) {",
    "    outbox = { taskId, status: 'question', summary: '有个问题', files: [], handoff: '', questions: ['接口要软删除吗？'], verify: '' }",
    "  } else {",
    "    const files = []",
    "    for (const rel of deliverable) {",
    "      const p = join(cwd, rel)",
    "      try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'x'); files.push(rel) } catch { /* skip */ }",
    "    }",
    "    outbox = { taskId, status: 'done', summary: '完成', files, handoff: '', questions: [], verify: '' }",
    "  }",
    "  try { mkdirSync(dirname(outboxFile), { recursive: true }); writeFileSync(outboxFile, JSON.stringify(outbox, null, 2)) } catch { /* ignore */ }",
    "  process.exit(0)",
    "})",
  ].join('\n'),
  'utf8',
)

const cfg = parseMemberCliConfig({ mode: 'cli', preset: 'custom', command: process.execPath, args: [fakeCli], useMemberModel: false })
const task = { taskId: 't1', owner: 'GLM', role: '后端', ask: '写接口', deliverable: ['a.txt'], deps: [], verify: '', phase: 'dev', attempt: 0, createdAt: new Date().toISOString() }

try {
  writeTask(workspace, task)

  // 1) 成员提问：跑 CLI → outbox status=question
  await runMemberCliTurn({ sessionKey: 'q-ask', cfg, workspace, prompt: 'ASK_QUESTION', permission: 'workspace-write', timeoutMs: 20_000, taskId: 't1', memberName: 'GLM' })
  const qOutcome = collectOutcome(workspace, task)
  check('collectOutcome 识别 question', qOutcome.status === 'question' && qOutcome.questions[0] === '接口要软删除吗？' && qOutcome.ok === false, JSON.stringify(qOutcome))

  // 2) 路由给负责人 inbox
  const routed = routeQuestion(workspace, task, 'deepseek')
  check('问题投进负责人 inbox', routed.length === 1 && readInbox(workspace, 'deepseek').some((m) => m.type === 'question' && m.taskId === 't1' && m.body.includes('软删除')))

  // 3) 负责人回答 → 成员 inbox
  appendInbox(workspace, 'GLM', { from: 'deepseek', to: 'GLM', taskId: 't1', type: 'answer', body: '要软删除' })

  // 4) 读答案
  check('成员读到负责人回答', readAnswerFor(workspace, 'GLM', 't1') === '要软删除')
  check('没有答案时返回 null', readAnswerFor(workspace, 'GLM', 't-not-exist') === null)

  // 5) 重启：带答案重跑 → outbox done → 收口通过
  await runMemberCliTurn({ sessionKey: 'q-done', cfg, workspace, prompt: '已回答：要软删除，继续完成', permission: 'workspace-write', timeoutMs: 20_000, taskId: 't1', memberName: 'GLM' })
  const done = collectOutcome(workspace, task)
  check('答案回传后重启收口通过', done.ok === true && done.status === 'done' && done.missingFiles.length === 0, JSON.stringify(done))

  // 6) 编排器重启带答案（§7.4）：预置 answer → runTaskGraph 重试 → 第二轮 prompt 前置答案
  {
    const ws2 = mkdtempSync(join(tmpdir(), 'at-cli-question-orch-'))
    process.env.AT_CLI_TEAM = '1'
    try {
      writeTask(ws2, { taskId: 't1', owner: 'GLM', role: 'dev', ask: '写接口', deliverable: ['a.txt'], deps: [], verify: '', phase: 'dev', attempt: 0, createdAt: new Date().toISOString() })
      appendInbox(ws2, 'GLM', { from: 'deepseek', to: 'GLM', taskId: 't1', type: 'answer', body: '要软删除' })
      const prompts = []
      await runTaskGraph(
        [{ id: 't1', title: '后端', owner: 'GLM', ask: '写接口', deps: [], deliverable: ['a.txt'] }],
        {
          workspace: ws2,
          concurrency: 1,
          maxAttempts: 2,
          call: async (_o, ask, _p, _b, cwd) => {
            prompts.push(ask)
            if (prompts.length === 1) return { ok: false, text: '' }
            writeFileSync(join(cwd, 'a.txt'), 'x')
            return { ok: true, text: 'done' }
          },
          handoffOf: () => '',
          addHandoff: () => {},
          readFeedback: () => [],
          allMembers: ['GLM'],
        },
      )
      check('编排器重启带负责人回答', prompts.length === 2 && prompts[1].includes('【负责人回答】要软删除'), JSON.stringify(prompts.map((p) => p.slice(0, 60))))
    } finally {
      delete process.env.AT_CLI_TEAM
      rmSync(ws2, { recursive: true, force: true })
    }
  }
} finally {
  rmSync(workspace, { recursive: true, force: true })
  rmSync(bin, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? 'CLI-first 澄清问答校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
