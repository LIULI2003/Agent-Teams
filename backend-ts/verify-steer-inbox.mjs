/**
 * 插话（steer）验收（2026-12-24）
 *
 * 用法：node backend-ts/verify-steer-inbox.mjs
 *
 * 插话这件事分两半，各钉各的：
 *   ① 文件协议：收件箱里的 type=steer 条目 + ack 账本（谁处理过哪条）。
 *      CLI 成员没有会话记忆、也收不到产品消息 —— 收件箱是他唯一知道
 *      "用户临时改主意"的通道，所以协议必须稳。
 *   ② 落地接线：CLI 提示词里真的有"每步读一次收件箱"这条规则；
 *      巡检表记得住这一轮的 sessionKey（插话要找"正在跑的那一个 agent"）；
 *      服务端有 steer RPC、DSH 引擎有 steer 出口。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ackSteer,
  appendSteer,
  readInbox,
  readPendingSteers,
  readSteerAcks,
  readSteers,
} from './core/mailbox.ts'
import { parseMemberCliConfig, runMemberCliTurn } from './capability/memberCli.ts'
import { beginRun, endRun, snapshot } from './capability/watchdog.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const workspace = mkdtempSync(join(tmpdir(), 'at-steer-'))
const bin = mkdtempSync(join(tmpdir(), 'at-steer-bin-'))
const serverSrc = readFileSync(new URL('./server.ts', import.meta.url), 'utf8')
const steerRpcSrc = readFileSync(new URL('./rpc/steer.ts', import.meta.url), 'utf8')
const steerCoreSrc = readFileSync(new URL('./core/steer.ts', import.meta.url), 'utf8')
const dshSrc = readFileSync(new URL('./own/dshRuntime.ts', import.meta.url), 'utf8')
const memberCliSrc = readFileSync(new URL('./capability/memberCli.ts', import.meta.url), 'utf8')

try {
  // ── 1. 文件协议：插话条目 + ack 账本 ──────────────────────────────────
  check('插话能写进成员收件箱', appendSteer(workspace, 'GLM', '先别改数据库 schema'))
  const box = readInbox(workspace, 'GLM')
  check('插话条目的 type 是 steer', box.some((m) => m.type === 'steer'), JSON.stringify(box))
  check('插话条目带正文', box.some((m) => m.body === '先别改数据库 schema'))
  check('插话默认是「立刻生效」', readSteers(workspace, 'GLM')[0]?.mode === 'steer', JSON.stringify(readSteers(workspace, 'GLM')))
  check('插话能被读回来', readSteers(workspace, 'GLM').length === 1, String(readSteers(workspace, 'GLM').length))
  check('没确认过的插话算待处理', readPendingSteers(workspace, 'GLM').length === 1)

  appendSteer(workspace, 'GLM', '这个先放一放', { mode: 'queue' })
  check('排队的插话标成 queue', readSteers(workspace, 'GLM').some((m) => m.mode === 'queue'))
  check('两种插话都在待处理里', readPendingSteers(workspace, 'GLM').length === 2, String(readPendingSteers(workspace, 'GLM').length))

  const first = readPendingSteers(workspace, 'GLM')[0]
  check('确认一条插话能写进 ack 账本', ackSteer(workspace, 'GLM', first.ts))
  check('ack 账本能读回时间戳', readSteerAcks(workspace, 'GLM').includes(first.ts), JSON.stringify(readSteerAcks(workspace, 'GLM')))
  check('确认过的插话不再待处理', readPendingSteers(workspace, 'GLM').length === 1, String(readPendingSteers(workspace, 'GLM').length))
  check('确认过的插话仍留在收件箱里（留痕）', readSteers(workspace, 'GLM').length === 2)
  check('空插话不落盘', appendSteer(workspace, 'GLM', '   ') === false)
  check('别的成员看不到这条插话', readSteers(workspace, 'Qwen').length === 0)

  // ── 2. CLI 提示词：真的有"每步读收件箱"这条规则 ──────────────────────
  const fakeCli = join(bin, 'echo-cli.mjs')
  writeFileSync(
    fakeCli,
    [
      "let input = ''",
      "process.stdin.setEncoding('utf8')",
      "process.stdin.on('data', (c) => { input += c })",
      "process.stdin.on('end', () => { process.stdout.write(input); process.exit(0) })",
    ].join('\n'),
    'utf8',
  )
  const cfg = parseMemberCliConfig({
    mode: 'cli',
    preset: 'custom',
    command: process.execPath,
    args: [fakeCli],
    useMemberModel: false,
  })
  const cliRun = await runMemberCliTurn({
    sessionKey: `verify-steer-${Date.now()}`,
    cfg,
    workspace,
    prompt: '实现商品接口',
    permission: 'workspace-write',
    timeoutMs: 20_000,
    memberName: 'GLM',
  })
  const cliPrompt = String(cliRun.text || '')
  check('CLI 跑起来了（假 CLI 回显提示）', cliRun.ok, cliRun.rawError)
  check('CLI 提示里有「用户插话」这一段', cliPrompt.includes('用户插话'), cliPrompt.slice(0, 200))
  check(
    'CLI 提示指向自己的收件箱（按成员名指名）',
    cliPrompt.includes('.agentteams/team/inbox/GLM.jsonl'),
    cliPrompt.slice(0, 400),
  )
  check('CLI 提示里有 ack 账本路径', cliPrompt.includes('.agentteams/team/inbox/GLM.ack.jsonl'))
  check('CLI 提示说清了「每一步开始前读一次」', /每一步开始前/.test(cliPrompt))
  check('CLI 提示没把插话规则写死在别的成员上', !cliPrompt.includes('inbox/Qwen.jsonl'))

  // ── 3. 巡检表记得住这一轮的会话键 ────────────────────────────────────
  const gid = 'verify-steer-gid'
  beginRun(gid, 'GLM', 'dsh', 1, `${gid}|w|GLM|s1|`)
  const run = snapshot(gid).runs.find((r) => r.member === 'GLM')
  check('巡检表记住了 sessionKey（插话要找正在跑的那一轮）', run?.sessionKey === `${gid}|w|GLM|s1|`, JSON.stringify(run))
  endRun(gid, 'GLM', true)

  // ── 4. 落地接线 ──────────────────────────────────────────────────────
  check('服务端有 steer RPC（rpc/steer.ts 的工厂，已展开进 server.ts）', /steer: async \(body/.test(steerRpcSrc) && serverSrc.includes('createSteerRpc'))
  check(
    'steer RPC 认 steer / queue / restart 三种时机',
    steerRpcSrc.includes("rawMode === 'queue' ? 'queue' : rawMode === 'restart' ? 'restart' : 'steer'"),
  )
  check('steer RPC 指名收件人（校验成员在这个团队里）', steerRpcSrc.includes('group_agents ga JOIN agents a'))
  check(
    'steer RPC 如实回报生效时机（now / next-step / next-round / sent）',
    /effect: 'now'/.test(steerRpcSrc) &&
      /effect: 'next-step'/.test(steerRpcSrc) &&
      /effect: 'next-round'/.test(steerRpcSrc) &&
      /effect: 'sent'/.test(steerRpcSrc),
  )
  check('DSH 引擎有 steer 出口', dshSrc.includes('export function steerDshTurn'))
  check('DSH 的 steer 真的调 agent.steer（插进当前回合的下一步）', dshSrc.includes('agent.steer('))
  check('DSH 回合开始时登记 agent、结束时清掉', dshSrc.includes('activeTurnAgents.set(') && dshSrc.includes('activeTurnAgents.delete('))
  check('CLI 提示词里有插话规则（源码层面）', memberCliSrc.includes('用户插话（随时可能出现）'))
  check(
    '排队插话在下一轮提示词里带上（且带上就 ack）',
    steerCoreSrc.includes('用户插话（排队，等你这轮开始时处理）') &&
      serverSrc.includes('queuedSteerBlock(') &&
      serverSrc.includes('ackSteer(groupWorkspace'),
  )

  // ── 5. 打断重定向（B）：杀掉这一轮 + 带着这句话重跑 ───────────────────
  const runtimeSrc = readFileSync(new URL('./core/runtime.ts', import.meta.url), 'utf8')
  check('重定向请求有专门的通道（runtime 里按会话键存）', runtimeSrc.includes('export function requestRedirect') && runtimeSrc.includes('export function takeRedirect'))
  check('steer RPC 认 restart 这种时机', steerRpcSrc.includes("rawMode === 'restart' ? 'restart'"))
  check(
    'restart 会杀掉当前这一轮（CLI 杀进程 / DSH 中止回合）',
    steerRpcSrc.includes('cancelMemberCliTurn(sessionKey)') && steerRpcSrc.includes('mod.cancelDshTurn(sessionKey)'),
  )
  check('重跑时把插话放在原任务前面', steerCoreSrc.includes('redirectPrompt') && serverSrc.includes('redirectPrompt(toSend, redirect.text)'))
  check('CLI 分支会重跑一次', serverSrc.includes('runCliOnce(redirectPrompt(toSend, redirect.text))'))
  check('DSH 分支会重跑一次', serverSrc.includes('ip = await runOnce()') && /const redirect = takeRedirect\(dshSessionKey\)[\s\S]{0,400}ip = await runOnce\(\)/.test(serverSrc))
  check('重定向请求取走即消费（不会无限重跑）', runtimeSrc.includes('REDIRECTS.delete(key)'))

  // 重定向通道的行为：记一条 → 取走一次 → 第二次取不到
  const { requestRedirect, takeRedirect } = await import('./core/runtime.ts')
  requestRedirect('g-steer', 'sess-1', 'GLM', '改走别的方案')
  const got = takeRedirect('sess-1')
  check('重定向请求能记下也能取走', got?.text === '改走别的方案' && got?.member === 'GLM', JSON.stringify(got))
  check('重定向请求取走就没了（最多重跑一次）', takeRedirect('sess-1') === null)
  requestRedirect('g-steer', 'sess-2', 'Qwen', '换个思路')
  check('不同成员的会话键不会串', takeRedirect('sess-1') === null && takeRedirect('sess-2')?.member === 'Qwen')

  // ── 6. RPC 的判定分支（假 DB 跑一遍）────────────────────────────────
  {
    const sent = []
    const fakeDb = {
      prepare(sql) {
        return {
          get(...args) {
            if (sql.includes('FROM groups')) return { id: 'g1', workspace_path: workspace, kind: 'work' }
            if (sql.includes('group_agents ga JOIN agents a')) {
              const name = String(args[1] ?? '')
              return name === 'GLM' ? { name: 'GLM' } : undefined
            }
            return undefined
          },
        }
      },
    }
    const { createSteerRpc } = await import('./rpc/steer.ts')
    const rpc = createSteerRpc({
      db: fakeDb,
      currentGroupId: () => 'g1',
      workspaceFor: () => workspace,
      sendAsync: async (b) => {
        sent.push(b)
        return { ok: true, jobId: 'job-1' }
      },
      runTrace: () => {},
    })
    const r1 = await rpc.steer({ target: 'GLM', text: '先别改 schema', mode: 'steer' })
    check('目标没在跑时当普通消息发出去', r1.ok === true && r1.effect === 'sent', JSON.stringify(r1))
    check('发出去的消息指名收件人', sent[0]?.directTo === 'GLM', JSON.stringify(sent[0]))
    check('发出去的消息带着原文', sent[0]?.text === '先别改 schema', JSON.stringify(sent[0]))
    const r2 = await rpc.steer({ target: '不存在的人', text: 'x' })
    check('团队里没这个成员时报错（不乱发）', r2.ok === false && r2.effect === 'error', JSON.stringify(r2))
    check('报错时没有真的发出去', sent.length === 1, String(sent.length))
    const r3 = await rpc.steer({ text: 'x' })
    check('没指名收件人时报错', r3.ok === false && r3.effect === 'error', JSON.stringify(r3))
    const r4 = await rpc.steer({ target: 'GLM', text: '   ' })
    check('空插话时报错', r4.ok === false && r4.effect === 'error', JSON.stringify(r4))
  }
} finally {
  rmSync(workspace, { recursive: true, force: true })
  rmSync(bin, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '插话（steer）校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
