/**
 * 团队域 RPC（从 server.ts 拆出，2026-11-22）
 *
 * 第一批（读 + 轻写）：groups / team / groupSettings / setPermission / groupPerm / memberRole / sessions
 * 第二批（生命周期）：ensureTeam / bindTeam / deleteWorkspace
 * 第三批（增删改）：createGroup / saveGroup / deleteGroup / removeTeamFromWorkspace / restoreGroup
 * 第四批（会话轮换）：newSession / selectSession / clearMessages
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { SESSIONS, killActiveRuns, resetRuntimeForSession, rt } from '../core/runtime.ts'
import { clearRuns } from '../capability/watchdog.ts'
import { permissionPresetOf, presetFor } from '../capability/permissionPresets.ts'
type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown
    run: (...args: unknown[]) => unknown
  }
}

export type TeamRpcDeps = {
  currentGroupId: (body: Row) => string
  getDb: () => Db | null
  /** 组的模式与负责人 */
  groupMode: (gid: string) => { mode: string; host: string | null }
  setSetting: (key: string, value: string) => void
  /** 这个组的实际权限模式 */
  resolvedPerm: (gid: string) => string
  /** 这个组的实际审批策略（ask / never，2026-11-27） */
  resolvedApproval: (gid: string) => string
  defaultPerm: string
  /** group_agents.role → 身份卡名（负责人 / 后端 / 测试…） */
  tagOf: (gid: string, agentId: string) => string
  /** 当前会话 id */
  convSessionOf: (gid: string) => string
  /** 这个团队的所有会话 */
  listConvSessions: (gid: string) => Array<{ id: string }>
  // ── 生命周期需要的（第二批） ──────────────────────────────────
  newId: () => string
  stampIso: () => string
  /** 和 stampIso 不同：这个返回毫秒时间戳字符串（createGroup 用） */
  nowStamp: () => string
  cloneTeam: (src: string, ws: string, nameSuffix?: string) => string
  /** 清掉一个团队的全部数据（聊天/工单/看板/账本/记忆），返回清掉的行数 */
  purgeTeamData: (gid: string) => number
  clearCurrentGroup: (gid: string) => void
  runTrace: (msg: string) => void
  auditLog: (action: string, detail: string) => void
  /** 读一个 settings 键 */
  setting: (key: string) => unknown
  // ── 会话轮换（第四批） ────────────────────────────────────────
  /** 切到指定会话（不属于当前团队时返回 false） */
  setConvSession: (gid: string, sid: string) => boolean
  /** 新建一条会话并切过去 */
  newConvSession: (gid: string) => string | undefined
  /** 这个团队的会话库（可能为 null，回落到主库） */
  convDb: (gid: string) => Db | null
  /** 轮换会话 epoch（让引擎那边的上下文也失效） */
  bumpSessionEpoch: (gid: string) => string
}

export function createTeamRpc(deps: TeamRpcDeps) {
  const needDb = (): Db => {
    const db = deps.getDb()
    if (!db) throw new Error('数据库不可用')
    return db
  }

  return {
    /** 团队列表（左侧栏 / 切换器用）—— 这里逐字照搬 server.ts 的原实现，不重写 SQL */
    groups: (body: Row) => {
      const db = deps.getDb()
      if (!db) return { current: '', items: [] }
      const rows = db
        .prepare(
          `SELECT g.id AS id, COALESCE(g.name,'') AS name, COALESCE(g.kind,'group') AS kind,
                  COALESCE(g.workspace_path,'') AS ws,
                  COALESCE(NULLIF((SELECT MAX(updated_at) FROM work_runs WHERE gid = g.id), ''), g.created_at) AS last_at,
                  (SELECT COUNT(*) FROM group_agents ga WHERE ga.group_id = g.id) AS members,
                  COALESCE(g.mode,'Parallel') AS mode, COALESCE(g.avatar,'') AS avatar,
                  (SELECT COUNT(*) FROM group_agents ga2 WHERE ga2.group_id=g.id AND COALESCE(ga2.role,'')<>'') AS identity_count,
                  COALESCE(g.template_id,'') AS template_id, COALESCE(g.host_agent_id,'') AS host_agent_id
           FROM groups g WHERE COALESCE(g.archived,0) = 0 ORDER BY g.rowid`,
        )
        .all() as Array<Record<string, unknown>>

      const memberStmt = db.prepare(
        `SELECT a.id AS id, a.name AS name, COALESCE(a.avatar,'') AS avatar, COALESCE(ga.role,'') AS role
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 ORDER BY a.name`,
      )

      const items = rows.map((r) => {
        const id = String(r.id)
        const hostId = String(r.host_agent_id ?? '')
        const ws = String(r.ws ?? '')
        const kind = String(r.kind ?? 'group')
        const isWork = ws.trim() !== '' || kind === 'work'
        const members = memberStmt.all(id) as Array<Record<string, unknown>>
        const avatars = members.slice(0, 9).map((m) => {
          const av = String(m.avatar ?? '')
          return { name: m.name ?? '', avatar: av.length > 60000 ? '' : av }
        })
        const memberList = members.map((m) => ({
          id: m.id,
          name: m.name ?? '',
          role: String(m.role ?? ''),
          isHost: m.id === hostId,
        }))
        const memberNames = members.map((m) =>
          m.id === hostId ? `${m.name ?? ''}（负责人）` : (m.name ?? ''),
        )
        const identityCount = Number(r.identity_count ?? 0)
        return {
          avatars,
          id,
          templateId: r.template_id ?? '',
          host: hostId,
          memberNames,
          memberList,
          name: r.name ?? '',
          kind: isWork ? 'work' : kind,
          members: Number(r.members ?? 0),
          ws,
          lastAt: String(r.last_at ?? ''),
          mode: r.mode ?? 'Parallel',
          avatar: r.avatar ?? '',
          hasIdentity: identityCount > 0,
          identityCount,
          busy: false,
        }
      })
      return { current: deps.currentGroupId(body), items }
    },

    /** 团队的模式 + 成员（看板/头部用） */
    team: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) return { host: '', roles: {}, members: [] }
      const db = deps.getDb()
      if (!db) return { host: '', roles: {}, members: [] }
      const { mode, host } = deps.groupMode(gid)
      const rows = db
        .prepare(
          `SELECT a.id AS id, a.name AS name, COALESCE(ga.role,'') AS role, COALESCE(a.avatar_color,'') AS color
           FROM group_agents ga JOIN agents a ON a.id = ga.agent_id
           WHERE ga.group_id = ?1 ORDER BY a.name`,
        )
        .all(gid) as Array<{ id: string; name: string; role: string; color: string }>
      return {
        mode,
        host: host ?? '',
        members: rows.map((r) => ({
          id: r.id,
          name: r.name,
          role: r.role,
          isHost: host !== null && r.id === host,
          color: r.color || '#6E8BFF',
        })),
      }
    },

    /** 团队设置面板：名字 / 描述 / 系统提示词 / 成员 / 可加入的成员 */
    groupSettings: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const db = deps.getDb()
      if (!gid || !db) return { id: '', name: '', members: [] }
      const g = db
        .prepare(
          `SELECT COALESCE(name,'') AS name, COALESCE(description,'') AS descr,
                  COALESCE(group_system_prompt,'') AS sp, COALESCE(kind,'') AS kind,
                  COALESCE(mode,'Parallel') AS mode, COALESCE(host_agent_id,'') AS host
           FROM groups WHERE id=?1`,
        )
        .get(gid) as { name: string; descr: string; sp: string; kind: string; mode: string; host: string } | undefined
      if (!g) return { id: '', name: '', members: [] }
      const members = db
        .prepare(
          `SELECT a.id AS id, a.name AS name, COALESCE(ga.role,'') AS role
           FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
           WHERE ga.group_id=?1 ORDER BY a.name`,
        )
        .all(gid) as Array<{ id: string; name: string; role: string }>
      const available = db.prepare('SELECT id, name FROM agents ORDER BY name').all() as Array<{
        id: string
        name: string
      }>
      return {
        id: gid,
        name: g.name,
        description: g.descr,
        systemPrompt: g.sp,
        kind: g.kind,
        members,
        mode: g.mode,
        host: g.host,
        available,
      }
    },

    /** 设置团队权限模式 */
    setPermission: (body: Row) => {
      const gid = String(body.groupId ?? '') || deps.currentGroupId(body)
      const perm = String(body.permission ?? '')
      if (!['read-only', 'workspace-write', 'danger-full-access'].includes(perm)) {
        throw new Error(`不支持的权限模式：${perm}`)
      }
      deps.setSetting(`perm.${gid}`, perm)
      return { ok: true, permission: perm }
    },

    /** 读/写当前团队的权限模式 + 审批策略 */
    groupPerm: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) return { ok: false, mode: deps.defaultPerm, approval: 'ask', error: '还没有选中会话' }
      const key = `perm.${gid}`
      const preset = permissionPresetOf(body.preset)
      if (preset) {
        // 预设 = 一次写两个旋钮，读取方（resolvedPerm / resolvedApproval）不用知道预设
        deps.setSetting(key, preset.sandbox)
        deps.setSetting(`approval.${gid}`, preset.approval)
      }
      const mode = body.mode
      if (typeof mode === 'string' && ['read-only', 'workspace-write', 'danger-full-access'].includes(mode)) {
        deps.setSetting(key, mode)
      }
      // 审批策略：ask（默认，弹卡）/ never（无人值守，需要审批的动作直接拒绝）
      if (typeof body.approval === 'string' && ['ask', 'never', 'allow'].includes(body.approval)) {
        deps.setSetting(`approval.${gid}`, body.approval)
      }
      return {
        ok: true,
        mode: deps.resolvedPerm(gid),
        approval: deps.resolvedApproval(gid),
        preset: presetFor(deps.resolvedPerm(gid), deps.resolvedApproval(gid)),
      }
    },

    /**
     * 我是谁 / 我是不是负责人
     * MCP 启动时问这个，用来按角色过滤工具。
     */
    memberRole: (body: Row) => {
      const name = String(body.name ?? '').trim()
      const db = deps.getDb()
      if (!db || !name) return { role: '', isHost: false }
      const gid = deps.currentGroupId(body)
      if (!gid) return { role: '', isHost: false }
      const host = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
        | { host?: string | null }
        | undefined
      const row = db
        .prepare(
          `SELECT a.id AS id
           FROM group_agents ga JOIN agents a ON a.id = ga.agent_id
           WHERE ga.group_id = ?1 AND a.name = ?2
           LIMIT 1`,
        )
        .get(gid, name) as { id?: string } | undefined
      // group_agents.role 存的是身份卡 id，MCP 需要的是卡名（负责人 / 后端 / 测试…）
      // 标签制（2026-11-09）：role 里存的就是标签本身，直接返回，MCP 用它做工具过滤
      const tag = row?.id ? deps.tagOf(gid, String(row.id)) : ''
      return {
        role: String(tag ?? ''),
        isHost: Boolean(row?.id && host?.host && String(host.host) === String(row.id)),
      }
    },

    /** 这个团队的所有会话（多会话切换器） */
    sessions: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) return { items: [], current: '' }
      const cur = deps.convSessionOf(gid)
      const items = deps.listConvSessions(gid).map((s) => ({ ...s, current: s.id === cur }))
      return { items, current: cur, gid }
    },

    // ── 生命周期（第二批） ────────────────────────────────────────
    /**
     * 在某个工作区里"确保有一个 work 团队"：
     * 已有同 (workspace_path, workspace_group_id) 的就复用，否则从 src 克隆一份。
     */
    ensureTeam: (body: Row) => {
      const db = needDb()
      const src = String(body.groupId ?? '')
      const ws = String(body.workspacePath ?? '')
      if (!src) throw new Error('groupId 为空')
      if (!ws.trim()) throw new Error('workspacePath 为空')
      if (!(existsSync(ws) && statSync(ws).isDirectory())) {
        try {
          mkdirSync(ws, { recursive: true })
        } catch {
          /* 建不出来就让后面落库时暴露 */
        }
      }
      const existing = db
        .prepare("SELECT id FROM groups WHERE kind='work' AND workspace_path=?1 AND workspace_group_id=?2 LIMIT 1")
        .get(ws, src) as { id?: string } | undefined
      if (existing?.id) return { id: existing.id, created: false, kind: 'work' }

      const meta = db
        .prepare("SELECT COALESCE(name,'群聊') AS name, COALESCE(mode,'Parallel') AS mode FROM groups WHERE id=?1")
        .get(src) as { name?: string; mode?: string } | undefined
      if (!meta) throw new Error('找不到这个团队')
      const wsName = ws.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ws
      const teamName = `${wsName} · ${meta.name ?? '群聊'}`
      const id = deps.newId()
      db.prepare(
        `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, workspace_group_id)
         VALUES (?1, ?2, '', '', ?3, ?4, NULL, 'work', ?5, ?6)`,
      ).run(id, teamName, deps.stampIso(), meta.mode ?? 'Parallel', ws, src)
      db.prepare(
        `INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role)
         SELECT ?1, agent_id, muted, nickname, role FROM group_agents WHERE group_id = ?2`,
      ).run(id, src)
      db.prepare(
        "UPDATE groups SET group_system_prompt = COALESCE((SELECT group_system_prompt FROM groups WHERE id=?2),'') WHERE id=?1",
      ).run(id, src)
      return { id, created: true, kind: 'work', name: teamName }
    },

    /**
     * 把一个团队绑到工作区。
     * 已经绑在这个工作区 → 什么都不做；绑在别处 → 克隆一个独立实例；
     * 未绑定 → 就地绑定（绝不克隆，否则每点一次就多一个同名团队）。
     */
    bindTeam: (body: Row) => {
      const db = needDb()
      const gid = String(body.groupId ?? '')
      const ws = String(body.workspacePath ?? '').trim()
      if (!gid) throw new Error('groupId 为空')
      if (!ws) throw new Error('workspacePath 为空')
      if (!(existsSync(ws) && statSync(ws).isDirectory())) {
        try {
          mkdirSync(ws, { recursive: true })
        } catch {
          /* 同上 */
        }
      }
      const row = db.prepare("SELECT COALESCE(workspace_path,'') AS ws FROM groups WHERE id=?1").get(gid) as
        | { ws?: string }
        | undefined
      const bound = (row?.ws ?? '').trim()
      if (bound !== '') {
        if (bound.toLowerCase() === ws.toLowerCase()) {
          return { ok: true, id: gid, workspacePath: ws, cloned: false }
        }
        const nid = deps.cloneTeam(gid, ws)
        db.prepare('UPDATE groups SET template_id = ?1 WHERE id = ?2').run(gid, nid)
        deps.auditLog('bindTeam', `template=${gid} → instance=${nid} ws=${ws} (clone)`)
        return { ok: true, id: nid, templateId: gid, workspacePath: ws, cloned: true }
      }
      db.prepare("UPDATE groups SET workspace_path = ?1, kind = 'work' WHERE id = ?2").run(ws, gid)
      deps.auditLog('bindTeam', `team=${gid} ws=${ws} (in place)`)
      return { ok: true, id: gid, workspacePath: ws, cloned: false }
    },

    /**
     * 删工作区：默认 detach（清数据 + 解绑，团队保留），hard=true 连团队一起删。
     */
    deleteWorkspace: (body: Row) => {
      const db = needDb()
      const ws = String(body.workspacePath ?? '').trim()
      if (!ws) throw new Error('workspacePath 为空')
      const teams = db
        .prepare(
          `SELECT g.id AS id, COALESCE(g.kind,'work') AS kind, COALESCE(g.workspace_path,'') AS path,
                  (SELECT agent_id FROM group_agents ga WHERE ga.group_id = g.id LIMIT 1) AS agent
           FROM groups g WHERE g.kind='work' AND lower(COALESCE(g.workspace_path,'')) = lower(?1)`,
        )
        .all(ws) as Array<{ id: string; kind: string; path: string; agent?: string | null }>
      const hard = body.hard === true
      const names: string[] = []
      if (!hard) {
        for (const t of teams) {
          // ★ 先清数据再解绑（顺序不能反：会话库路径依赖解绑前的 workspace_path）。
          const purged = deps.purgeTeamData(t.id)
          db.prepare("UPDATE groups SET workspace_path = '', workspace_group_id = NULL WHERE id = ?1").run(t.id)
          const n = db.prepare("SELECT COALESCE(name,'') AS name FROM groups WHERE id=?1").get(t.id) as
            | { name?: string }
            | undefined
          if (n?.name) names.push(n.name)
          deps.runTrace(`deleteWorkspace detach ${t.id} purged=${purged}`)
        }
        for (const t of teams) deps.clearCurrentGroup(t.id)
        deps.auditLog('deleteWorkspace.detach', `path=${ws} teams=${names.join(',')}`)
        return { ok: true, path: ws, detached: teams.length, teams: 0, files: 0, names, mode: 'detach' }
      }
      let deletedTeams = 0
      const deletedFiles = 0
      for (const t of teams) {
        deps.purgeTeamData(t.id)
        try {
          db.prepare('DELETE FROM group_agents WHERE group_id = ?1').run(t.id)
        } catch {
          /* 已删 */
        }
        const n = db.prepare("SELECT COALESCE(name,'') AS name FROM groups WHERE id=?1").get(t.id) as
          | { name?: string }
          | undefined
        if (n?.name) names.push(n.name)
        try {
          db.prepare('DELETE FROM groups WHERE id = ?1').run(t.id)
        } catch {
          /* 已删 */
        }
        deletedTeams += 1
      }
      deps.auditLog('deleteWorkspace.hard', `path=${ws} deleted=${names.join(',')}`)
      return { ok: true, path: ws, teams: deletedTeams, files: deletedFiles, names }
    },

    // ── 团队增删改（第三批） ──────────────────────────────────────
    /** 新建团队：kind 由 body 指定，否则按"有工作区=work / 单人=direct / 多人=group"推断 */
    createGroup: (body: Row) => {
      const db = needDb()
      const name = String(body.name ?? '').trim()
      const ws = String(body.workspacePath ?? '')
      const kindIn = String(body.kind ?? '')
      const members = Array.isArray(body.members) ? (body.members as unknown[]).map(String) : []
      const kind = ['work', 'direct', 'group'].includes(kindIn)
        ? kindIn
        : ws !== ''
          ? 'work'
          : members.length === 1
            ? 'direct'
            : 'group'
      console.log(`[trace] createGroup name=${name || '(empty)'} kind=${kind} members=${members.join(',')}`)
      const id = deps.newId()
      const nm = name === '' ? '新群组' : name
      db.prepare(
        `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, workspace_group_id)
         VALUES (?1, ?2, '', '', ?3, 'Parallel', NULL, ?4, ?5, NULL)`,
      ).run(id, nm, deps.nowStamp(), kind, ws)
      const ins = db.prepare(
        "INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1, ?2, 0, NULL, '')",
      )
      for (const m of members) ins.run(id, m)
      return { ok: true, id }
    },

    /** 保存团队设置（名字 / 描述 / 系统提示词 / 负责人 / 模式 / 成员） */
    saveGroup: (body: Row) => {
      const db = needDb()
      const gid = String(body.groupId ?? '') || deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')

      if (typeof body.name === 'string' && body.name !== '') {
        db.prepare('UPDATE groups SET name = ?1 WHERE id = ?2').run(body.name, gid)
      }
      if (typeof body.description === 'string') {
        db.prepare('UPDATE groups SET description = ?1 WHERE id = ?2').run(body.description, gid)
      }
      if (typeof body.systemPrompt === 'string') {
        db.prepare('UPDATE groups SET group_system_prompt = ?1 WHERE id = ?2').run(body.systemPrompt, gid)
      }
      if (typeof body.hostAgentId === 'string') {
        const hv = body.hostAgentId.trim() === '' ? null : body.hostAgentId.trim()
        db.prepare('UPDATE groups SET host_agent_id = ?1 WHERE id = ?2').run(hv, gid)
      }
      if (typeof body.mode === 'string' && ['Parallel', 'Sequential', 'Host', 'Work', 'Team', 'Router'].includes(body.mode)) {
        db.prepare('UPDATE groups SET mode = ?1 WHERE id = ?2').run(body.mode, gid)
      }
      if (Array.isArray(body.members)) {
        db.prepare('DELETE FROM group_agents WHERE group_id = ?1').run(gid)
        const ins = db.prepare(
          "INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1, ?2, 0, NULL, '')",
        )
        for (const m of body.members as unknown[]) ins.run(gid, String(m))
      }
      return { ok: true, id: gid }
    },

    /**
     * 彻底删除团队（含所有子团队：template_id 指向自己的）。
     * 运行数据统一走 purgeTeamData（聊天/工单/看板/账本/记忆/项目/暂存）。
     */
    deleteGroup: (body: Row) => {
      const db = needDb()
      const gid = String(body.groupId ?? '')
      if (!gid) throw new Error('groupId 为空')

      // 收集：自己 + 所有子团队
      const ids = new Set<string>([gid])

      try {
        const kids = db.prepare('SELECT id FROM groups WHERE template_id = ?1').all(gid) as Array<{ id: string }>
        for (const k of kids) ids.add(String(k.id))
      } catch {
        /* 老库没有 template_id 列 */
      }

      let purged = 0
      const del = (sql: string, ...args: unknown[]) => {
        try {
          purged += Number(db.prepare(sql).run(...(args as never[])).changes ?? 0)
        } catch {
          /* 表/列可能不存在 */
        }
      }

      for (const id of ids) {
        purged += deps.purgeTeamData(id)
        del('DELETE FROM group_agents WHERE group_id = ?1', id)
        del('DELETE FROM groups WHERE id = ?1', id)
      }

      // 删掉的正好是"当前会话"时，把当前会话指针也清掉（否则界面会挂在一个已删除的 id 上）
      try {
        const cur = String(deps.setting('current_group') ?? '')
        if (cur && ids.has(cur)) {
          db.prepare("DELETE FROM settings WHERE key IN ('current_group','current.group')").run()
        }
      } catch {
        /* ignore */
      }
      if (String(deps.setting('current.group') ?? '') === gid) {
        try {
          db.prepare("DELETE FROM settings WHERE key='current.group'").run()
        } catch {
          /* ignore */
        }
      }
      deps.auditLog('deleteGroup', `gid=${gid} cascade=${ids.size} purged=${purged}`)
      return { ok: true, id: gid, purged, cascade: ids.size }
    },

    /**
     * 从工作区移除团队 = **解绑 + 清掉这个工作区的记忆**，团队本身保留。
     * 顺序很重要：先清数据（此时 workspace_path 还在，会话库路径才算得对），再解绑。
     */
    removeTeamFromWorkspace: (body: Row) => {
      const db = needDb()
      const gid = String(body.groupId ?? '')
      if (!gid) throw new Error('groupId 为空')
      const nameRow = db.prepare("SELECT COALESCE(name,'') AS name FROM groups WHERE id=?1").get(gid) as
        | { name?: string }
        | undefined
      if (!nameRow) throw new Error('找不到这个团队')
      let purged = 0
      try {
        purged = deps.purgeTeamData(gid)
      } catch (e) {
        deps.runTrace(`removeTeamFromWorkspace purge fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      const r = db.prepare("UPDATE groups SET workspace_path = '', workspace_group_id = NULL WHERE id = ?1").run(gid)
      if (Number(r.changes ?? 0) === 0) throw new Error('找不到这个团队')
      deps.clearCurrentGroup(gid)
      deps.auditLog('removeTeamFromWorkspace', `team=${gid} name=${nameRow.name ?? ''} purged=${purged}`)
      return { ok: true, id: gid, purged, kept: true, cleared: true }
    },

    /** 把归档的团队恢复出来 */
    restoreGroup: (body: Row) => {
      const db = needDb()
      const gid = String(body.groupId ?? '')
      if (!gid) throw new Error('groupId 为空')
      const info = db.prepare('UPDATE groups SET archived = 0 WHERE id = ?1').run(gid)
      if (Number(info.changes ?? 0) === 0) throw new Error('找不到这个会话')
      return { ok: true, restored: true }
    },

    // ── 会话轮换（第四批）────────────────────────────────────────
    /**
     * 新建会话：会话表加一条 + 切过去 + 让成员的引擎会话重建。
     * 换会话 = 换上下文，所以要把这个组所有成员的引擎会话丢掉。
     */
    newSession: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      killActiveRuns(gid)
      const sid = deps.newConvSession(gid)
      if (!sid) throw new Error('新建会话失败')
      let rotated = 0
      for (const key of [...SESSIONS.keys()]) {
        if (!key.startsWith(`${gid}::`)) continue
        SESSIONS.delete(key)
        rotated += 1
      }
      resetRuntimeForSession(gid)
      clearRuns(gid)
      deps.runTrace(`new-session ${gid} id=${sid} rotated=${rotated}`)
      return { ok: true, id: sid, rotatedSessions: rotated }
    },

    /** 切到某条已有会话（同样要重建引擎会话） */
    selectSession: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      killActiveRuns(gid)
      const sid = String(body.sessionId ?? '')
      if (!sid) throw new Error('缺少 sessionId')
      if (!deps.setConvSession(gid, sid)) throw new Error('这条会话不属于当前团队')
      for (const key of [...SESSIONS.keys()]) {
        if (key.startsWith(`${gid}::`)) SESSIONS.delete(key)
      }
      resetRuntimeForSession(gid)
      clearRuns(gid)
      deps.runTrace(`select-session ${gid} id=${sid}`)
      return { ok: true, id: sid }
    },

    /**
     * 清空消息：删掉这个团队所有会话的消息 + 会话表，并轮换 epoch
     * （epoch 落盘，重启也不回退 —— 确保 AI 那边真的"失忆"）。
     */
    clearMessages: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const src = deps.convDb(gid) ?? db
      let deleted = 0
      try {
        deleted = Number(src.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid).changes ?? 0)
      } catch {
        deleted = 0
      }
      if (src !== db) {
        try {
          db.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid)
        } catch {
          /* 主库没有残留就算了 */
        }
      }
      // 多会话：清空 = 这个团队的所有会话也一起清掉（下次会重新建一条"初始会话"）
      try {
        src.prepare('DELETE FROM conv_sessions WHERE group_id = ?1').run(gid)
      } catch {
        /* 老库没有会话表 */
      }
      const ep = deps.bumpSessionEpoch(gid)
      let rotated = 0
      for (const [key, st] of SESSIONS) {
        if (!key.startsWith(`${gid}::`)) continue
        const rest = key.slice(gid.length + 2)
        // key 现在是 gid::member::scope::wsTag（2026-11-08 加了工作区维度）
        const [member, scope, wsTag] = rest.split('::')
        st.id = `${gid}-${member}-${scope || 'work'}-${wsTag || 'nows'}-${ep}`
        st.turns = 0
        rotated += 1
      }
      rt(gid).streams.clear()
      rt(gid).steps = []
      return { ok: true, deleted, rotatedSessions: rotated }
    },
  }
}

