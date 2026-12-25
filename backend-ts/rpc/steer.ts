/**
 * 插话 RPC（2026-12-24）
 *
 * 成员正忙着的时候，用户临时想到一个点子，要能立刻递给他。
 *
 * 多 agent 场景**必须指名收件人**（body.target = 成员名）—— 不猜、不广播：
 * 团队里同时跑着几个人，"刚才那句话是跟谁说的"必须是确定的。
 *
 * 效果分五档，返回值如实说，不美化（前端照实显示，别写"已插话"糊弄）：
 *   · now        —— 已插进正在跑的那一轮，他下一个步骤就看到（DSH 引擎 steer）；
 *   · next-step  —— 已写进他的收件箱，他下一个工具步读到就改方向（CLI 成员）；
 *   · restart    —— 已打断当前这一轮，正带着这句话重跑；
 *   · next-round —— 已排队，等这一轮跑完，下一轮组装提示词时带上；
 *   · sent       —— 他现在没在跑，这条已经当普通消息发给他了。
 */
import { ackSteer, appendSteer, readSteers } from '../core/mailbox.ts'
import { requestRedirect, rt, takeRedirect } from '../core/runtime.ts'
import { cancelMemberCliTurn } from '../capability/memberCli.ts'
import { snapshot as watchSnapshot } from '../capability/watchdog.ts'

type Row = Record<string, unknown>

export interface SteerRpcDeps {
  db: { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } } | null
  currentGroupId: (body: Row) => string
  workspaceFor: (gid: string, ws?: string | null) => string
  /** 目标没在跑时，把这条当普通消息发出去（server.ts 的 sendAsync）。 */
  sendAsync: (body: Row) => Promise<{ ok?: boolean; busy?: boolean } | null>
  runTrace: (message: string) => void
}

export function createSteerRpc(deps: SteerRpcDeps) {
  return {
    /** 插话：把用户临时想到的点子递给某个正在干活的成员。 */
    steer: async (body: Row) => {
      const db = deps.db
      if (!db) throw new Error('数据库不可用')
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const target = String(body.target ?? '').trim()
      const text = String(body.text ?? '').trim()
      const rawMode = String(body.mode ?? 'steer')
      const mode = rawMode === 'queue' ? 'queue' : rawMode === 'restart' ? 'restart' : 'steer'
      if (!target) return { ok: false, effect: 'error', target: '', note: '没说要插话给谁' }
      if (!text) return { ok: false, effect: 'error', target, note: '插话内容是空的' }

      const group = db
        .prepare("SELECT id, workspace_path, kind FROM groups WHERE id=?1")
        .get(gid) as { id: string; workspace_path?: string; kind?: string } | undefined
      if (!group) throw new Error('找不到这个会话')

      // 收件人必须是这个团队的成员：插话是点名给某个人
      const member = db
        .prepare(
          'SELECT a.name AS name FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 AND a.name=?2',
        )
        .get(gid, target) as { name?: string } | undefined
      if (!member) return { ok: false, effect: 'error', target, note: `这个团队里没有成员「${target}」` }

      const workspace = deps.workspaceFor(gid, group.workspace_path)
      const run = watchSnapshot(gid).runs.find((r) => r.member === target)

      // ① 正在跑 + 打断重定向：杀掉当前这一轮，带着这句话重跑
      //   （CLI 成员杀子进程，DSH 成员中止当前回合；两边都由 callMember 那一轮收尾时重跑）
      if (run && mode === 'restart') {
        const sessionKey = String(run.sessionKey ?? '')
        requestRedirect(gid, sessionKey, target, text)
        if (run.channel.startsWith('cli:')) {
          try {
            cancelMemberCliTurn(sessionKey)
          } catch {
            /* 杀不掉也会走完这一轮，只是没打断成功 */
          }
        } else {
          try {
            const mod = await import('../own/dshRuntime.ts')
            mod.cancelDshTurn(sessionKey)
          } catch {
            /* 同上 */
          }
        }
        // ★ 打断可能没赶上（这一轮刚好收尾）：这时不能让重定向请求留在那儿 ——
        //   它会被这个成员的**下一轮**取走，突然生效一次（用户会莫名其妙）。
        //   确认成员还在跑，才算真的打断了。
        const alive = watchSnapshot(gid).runs.some((r) => r.member === target)
        if (!alive) {
          takeRedirect(sessionKey)
          appendSteer(workspace, target, text, { mode: 'queue' })
          deps.runTrace(`steer ${target} effect=next-round (restart missed) len=${text.length}`)
          return {
            ok: true,
            effect: 'next-round',
            target,
            note: `${target} 刚好收尾了，没打断成 → 已排队，下一轮给他`,
          }
        }
        appendSteer(workspace, target, text, { mode: 'steer' })
        deps.runTrace(`steer ${target} effect=restart len=${text.length}`)
        return { ok: true, effect: 'restart', target, note: `已打断 ${target}，正带着你的话重跑这一轮` }
      }

      // ② 正在跑 + 立刻插话：DSH 成员直接插进当前回合；CLI 成员落收件箱
      if (run && mode === 'steer') {
        if (run.channel === 'dsh' && run.sessionKey) {
          try {
            const mod = await import('../own/dshRuntime.ts')
            if (mod.steerDshTurn(run.sessionKey, text)) {
              // 留痕：也写一条进收件箱（引擎已经投出去了 → 立刻 ack，别重复生效）
              appendSteer(workspace, target, text, { mode: 'steer' })
              const steers = readSteers(workspace, target)
              const mine = steers[steers.length - 1]
              if (mine && String(mine.body ?? '').trim() === text) {
                ackSteer(workspace, target, mine.ts)
              }
              deps.runTrace(`steer ${target} effect=now len=${text.length}`)
              return { ok: true, effect: 'now', target, note: `已插话给 ${target}，他下一个步骤就会看到` }
            }
          } catch (e) {
            deps.runTrace(`steer ${target} engine-fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
          }
        }
        appendSteer(workspace, target, text, { mode: 'steer' })
        deps.runTrace(`steer ${target} effect=next-step len=${text.length}`)
        return { ok: true, effect: 'next-step', target, note: `已插话给 ${target}，他下一个工具步就会看到` }
      }

      // ③ 正在跑 + 排队：写收件箱，下一轮组装提示词时带上
      if (run && mode === 'queue') {
        appendSteer(workspace, target, text, { mode: 'queue' })
        deps.runTrace(`steer ${target} effect=next-round len=${text.length}`)
        return { ok: true, effect: 'next-round', target, note: `已排队给 ${target}，这一轮跑完后的下一轮生效` }
      }

      // ④ 他没在跑，但团队还忙 → 同样排队（这一轮结束后的下一轮给他）
      if (rt(gid).busy) {
        appendSteer(workspace, target, text, { mode: 'queue' })
        deps.runTrace(`steer ${target} effect=next-round (group busy) len=${text.length}`)
        return { ok: true, effect: 'next-round', target, note: `${target} 现在没在跑，团队还在忙 → 已排队，下一轮给他` }
      }

      // ⑤ 他没在跑，团队也闲 → 当普通消息发给他
      try {
        const job = await deps.sendAsync({ ...body, groupId: gid, text, directTo: target })
        if (job?.busy) {
          appendSteer(workspace, target, text, { mode: 'queue' })
          return { ok: true, effect: 'next-round', target, note: `${target} 现在没在跑，团队还在忙 → 已排队，下一轮给他` }
        }
        deps.runTrace(`steer ${target} effect=sent len=${text.length}`)
        const pending = readSteers(workspace, target).filter((m) => String(m.mode ?? '') === 'steer').length
        return {
          ok: true,
          effect: 'sent',
          target,
          note: `${target} 现在没在跑 → 这条已经当消息发给他了${pending ? `（还有 ${pending} 条插话等他处理）` : ''}`,
        }
      } catch (e) {
        return {
          ok: false,
          effect: 'error',
          target,
          note: `插话没送出去：${String((e as Error)?.message ?? e).slice(0, 120)}`,
        }
      }
    },
  }
}
