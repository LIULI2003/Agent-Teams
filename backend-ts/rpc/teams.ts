/**
 * 团队（group）管理 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 *   createTeam  新建一个团队：建工作区目录、写 groups 行、把成员绑进去
 *   saveTeam    改团队的名称/模式/成员
 *
 * 它只写库和文件系统，不调模型 —— 所以能整块搬，也能用假 db 单测。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface TeamsRpcDeps {
  db: Db | null
  /** 当前会话必须存在（没有就抛） */
  requireCurrent: (body: Row) => string
  newId: () => string
  stampIso: () => string
  /** 模式归一化（team / work / ...） */
  normalizeMode: (raw: unknown) => string
  /** 读一个团队的 mode */
  groupMode: (gid: string) => string
  /** 支持的团队模式清单 */
  MODES: readonly string[]
}

export function createTeamsRpc(deps: TeamsRpcDeps) {
  const { db, requireCurrent, newId, stampIso, normalizeMode, groupMode, MODES } = deps

  return {
    createTeam: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const ws = String(body.workspacePath ?? '').trim()
      const name = String(body.name ?? '').trim()
      if (!name) throw new Error('团队名称为空')
      const avatar = String(body.avatar ?? '')
      const prompt = String(body.prompt ?? '')
      const modeRaw = String(body.mode ?? '')
      // 2026-11-26：createTeam 建的团队 kind 固定是 work，模式默认也应该是 Work。
      // 以前不传 mode 会落到 Parallel —— 团队成员各自答一句，根本不走规划/派活。
      const mode = modeRaw ? normalizeMode(modeRaw) : 'Work'
      const members = Array.isArray(body.members) ? (body.members as Array<Record<string, unknown>>) : []
      if (members.length === 0) throw new Error('至少选择一个成员')
  
      // 统一成 { agentId, tag }
      // 2026-11-25 身份库删除：老 UI 传的 members[].cardId 回查卡名分支一并去掉，只认 tag。
      const pickTag = (m: Record<string, unknown>): string => String(m.tag ?? '').trim()
      const list = members
        .map((m) => ({ agentId: String(m.agentId ?? '').trim(), tag: pickTag(m) }))
        .filter((m) => m.agentId)
      // 去标签（2026-11-09）：标签不再必须，只用于兼容旧数据；派活按成员名
  
      // 标签不能重复（一个标签只能对应一个人，派活才有唯一解）
      const seen = new Set<string>()
      for (const m of list) {
        if (!m.tag) continue
        const key = m.tag.toLowerCase()
        if (seen.has(key)) throw new Error(`标签「${m.tag}」重复了：一个标签只能对应一个人`)
        seen.add(key)
      }
      // 测试员（可空）：显式指定谁来跑测试关卡
      const testerId = String(body.testerAgentId ?? '').trim()
  
      if (ws && !(existsSync(ws) && statSync(ws).isDirectory())) {
        try {
          mkdirSync(ws, { recursive: true })
        } catch {
          /* 目录建不出来就让后面落库时暴露 */
        }
      }
      const id = newId()
      const wantHost = String(body.hostAgentId ?? '').trim()
      const hostAgentId =
        (wantHost && list.some((m) => m.agentId === wantHost) ? wantHost : '') ||
        list.find((m) => /负责人|产品|PM|lead/i.test(m.tag))?.agentId ||
        list[0]?.agentId ||
        null
      db.prepare(
        `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, avatar, project_skill, tester_agent_id)
         VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, 'work', ?7, ?8, ?9, ?10)`,
      ).run(
        id, name, prompt, stampIso(), mode, hostAgentId, ws, avatar,
        String(body.projectSkill ?? '').trim() || null,
        testerId && list.some((m) => m.agentId === testerId) ? testerId : null,
      )
  
      const ins = db.prepare(
        'INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1, ?2, 0, NULL, ?3)',
      )
      // 2026-11-26：负责人没填标签时自动补「负责人」。
      // 单负责人团队（其他人由负责人按项目拉）就靠这个标签立身份，UI 也不用再强制填。
      for (const m of list) {
        const tag = !m.tag && m.agentId === hostAgentId ? '负责人' : m.tag
        ins.run(id, m.agentId, tag)
      }
      return { ok: true, id, host: hostAgentId, mode }
    },

    /**
     * 随时加人（2026-11-26）
     *
     * 不经过规划轮：把本机一个 AI 加进当前团队（可带角色）。
     * 两个入口都走这里：成员工具 `recruit_agent`、会话设置里的「添加成员」。
     * 加完立刻写 group_agents，下一次派活/委派就能找到他；身份块也会带上角色。
     */
    recruitMember: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = String(body.groupId ?? '') || requireCurrent(body)
      if (!gid) throw new Error('还没有选中会话')
      const agentId = String(body.agentId ?? '').trim()
      const agentName = String(body.agentName ?? body.name ?? '').trim()
      if (!agentId && !agentName) throw new Error('agentId 或 agentName 必填')
      const row = (agentId
        ? db.prepare('SELECT id, name FROM agents WHERE id=?1').get(agentId)
        : db.prepare('SELECT id, name FROM agents WHERE name=?1').get(agentName)) as
        | { id?: string; name?: string }
        | undefined
      if (!row?.id) throw new Error('找不到这个 AI')
      const role = String(body.role ?? '').trim().slice(0, 20)
      const cur = db
        .prepare("SELECT COALESCE(role,'') AS role FROM group_agents WHERE group_id=?1 AND agent_id=?2")
        .get(gid, row.id) as { role?: string } | undefined
      const name = String(row.name ?? agentName)
      if (cur) {
        const changed = Boolean(role && role !== String(cur.role ?? ''))
        if (changed) {
          db.prepare('UPDATE group_agents SET role=?1 WHERE group_id=?2 AND agent_id=?3').run(role, gid, row.id)
        }
        return {
          ok: true,
          added: false,
          updated: changed,
          member: { id: String(row.id), name, role: changed ? role : String(cur.role ?? '') },
        }
      }
      db.prepare(
        'INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1,?2,0,NULL,?3)',
      ).run(gid, row.id, role)
      return { ok: true, added: true, updated: false, member: { id: String(row.id), name, role } }
    },

    saveTeam: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = String(body.groupId ?? '') || requireCurrent(body)
      const shellRow = db
        .prepare(
          `SELECT CASE WHEN COALESCE(workspace_path,'')='' AND COALESCE(template_id,'')='' THEN 1 ELSE 0 END AS shell
           FROM groups WHERE id=?1`,
        )
        .get(gid) as { shell?: number } | undefined
      const isShell = Number(shellRow?.shell ?? 0) === 1
  
      const modeRaw = String(body.mode ?? '').trim()
      if (modeRaw && MODES.includes(normalizeMode(modeRaw))) {
        const mode = normalizeMode(modeRaw)
        db.prepare('UPDATE groups SET mode = ?1 WHERE id = ?2').run(mode, gid)
        if (isShell) db.prepare('UPDATE groups SET mode = ?1 WHERE template_id = ?2').run(mode, gid)
      }
  
      const roles = body.roles as Record<string, unknown> | undefined
      if (roles && typeof roles === 'object') {
        db.prepare("UPDATE group_agents SET role = '' WHERE group_id = ?1").run(gid)
        const upd = db.prepare('UPDATE group_agents SET role = ?1 WHERE group_id = ?2 AND agent_id = ?3')
        for (const [agent, role] of Object.entries(roles)) upd.run(String(role ?? ''), gid, agent)
      }
  
      const hostRaw = body.host
      if (typeof hostRaw === 'string') {
        if (hostRaw === '') {
          db.prepare('UPDATE groups SET host_agent_id = NULL WHERE id = ?1').run(gid)
          if (isShell) db.prepare('UPDATE groups SET host_agent_id = NULL WHERE template_id = ?1').run(gid)
        } else {
          db.prepare('UPDATE groups SET host_agent_id = ?1 WHERE id = ?2').run(hostRaw, gid)
          if (isShell) db.prepare('UPDATE groups SET host_agent_id = ?1 WHERE template_id = ?2').run(hostRaw, gid)
        }
      }
  
      const now = groupMode(gid)
      return { ok: true, mode: now.mode, host: now.host ?? '' }
    },
  }
}
