/**
 * 成员（agent）管理 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 六个 RPC 覆盖「成员」这一面：
 *   saveAgent     新增/编辑成员（含 API key 加密落库、模型列表）
 *   agentModels   用这个成员的 key 拉一次可用模型（"刷新模型"按钮）
 *   agentTest     用这个成员的配置真的发一句话（"测试连接"）
 *   cards         看板用的成员卡（名字 / 角色 / 头像 / 最后一句 / 消息数）
 *   avatarResolve 头像解析（内置 id → 图片字节，或 data URL / http 地址）
 *   memberCli     读成员的原生 CLI 执行后端配置
 *
 * 依赖都是纯数据/纯函数：db、会话库、几个头像与密钥助手 —— 所以能整块搬，
 * 也意味着可以用假 db 单测（见 verify-members-rpc.mjs）。
 */
import { icoToPng } from '../capability/ico2png.ts'
import { parseMemberPreset, readMemberPreset } from '../capability/memberPreset.ts'
import { parseMemberCliConfig, probeMemberCli, readMemberCliConfig } from '../capability/memberCli.ts'
import { ADAPTERS, resolveAgentAdapter } from '../capability/agentAdapters/index.ts'
import { adapterProbeVerdict } from '../capability/agentAdapters/probe.ts'
import { encryptKey, invalidateKeys } from '../core/dpapi.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface MembersRpcDeps {
  db: Db | null
  /** 某个会话自己的库（没有则回落到主库） */
  convDb: (gid: string) => Db | null | undefined
  currentGroupId: (body: Row) => string
  newId: () => string
  stampIso: () => string
  /** 解一个成员的 api_key（密文 → 明文；解不开返回 null） */
  decryptOne: (blob: string) => Promise<string | null>
  /** 把成员配置拼成 chat/completions 地址 */
  chatCompletionsUrl: (base: string) => string
  /** 端点诊断（agentTest 用；返回错误说明或 null） */
  diagnoseEndpoint: (base: string, model: string) => string | null
  /** 头像 data URL 规范化（限制大小/MIME） */
  avatarDataUrlNormalized: (dataUrl: string) => string
  /** 内置头像的 MIME（按文件头判断；不认识的返回空串） */
  avatarMimeOf: (buf: Buffer) => string
  /** 内置头像 id → 前端可访问地址 */
  avatarProductHost: (host: string) => string
}

export function createMembersRpc(deps: MembersRpcDeps) {
  const {
    db,
    convDb,
    currentGroupId,
    newId,
    stampIso,
    decryptOne,
    chatCompletionsUrl,
    diagnoseEndpoint,
    avatarDataUrlNormalized,
    avatarMimeOf,
    avatarProductHost,
  } = deps

  return {
    saveAgent: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const aidRaw = String(body.agentId ?? '')
      const existing = aidRaw
        ? ((db.prepare('SELECT id FROM agents WHERE id = ?1').get(aidRaw) as { id?: string } | undefined)?.id ?? null)
        : null
      const id = existing ?? newId()
      // 只有「带了 agentId 且确实等于这个 id」才算编辑，否则当新建（Rust 的 is_new 判定）
      const isNew = !(aidRaw !== '' && aidRaw === id)
  
      const name = String(body.name ?? '')
      const baseUrl = String(body.baseUrl ?? '')
      const model = String(body.model ?? '')
      const sysPrompt = String(body.systemPrompt ?? '')
      const color = String(body.color ?? '#4A6BF5')
      const apiKeyPlain = String(body.apiKey ?? '')
      const thinking = String(body.thinking ?? 'low') // 思考等级：low | medium | high
      // 头像：前端抓到后传回来一起存。
      // 之前 UPDATE 语句里**根本没有 avatar 这一列**，
      // 所以即使联网抓到了头像，保存成员时也会被丢掉（只留在前端 state 里，刷新即没）。
      // 空字符串表示"不改动"（前端可能没抓过头像，别把已有的清了）。
      // 存之前统一归一化：ICO → PNG（浏览器 100% 支持，圆形裁切边缘也干净）。
      const avatarIn = avatarDataUrlNormalized(String(body.avatar ?? ''))
  
      if (isNew) {
        const nm = name === '' ? '??AI' : name
        const enc = apiKeyPlain === '' ? '' : ((await encryptKey(apiKeyPlain)) ?? apiKeyPlain)
        db.prepare(
          `INSERT INTO agents (id, name, provider, base_url, model, api_key, system_prompt, avatar_color, avatar, created_at, temperature, max_tokens, top_p)
           VALUES (?1, ?2, 'openai', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0.7, 0, 1.0)`,
        ).run(id, nm, baseUrl, model, enc, sysPrompt, color, avatarIn, stampIso())
      } else {
        if (name !== '') db.prepare('UPDATE agents SET name = ?1 WHERE id = ?2').run(name, id)
        db.prepare(
          'UPDATE agents SET base_url = ?1, model = ?2, system_prompt = ?3, avatar_color = ?4, thinking = ?5 WHERE id = ?6',
        ).run(baseUrl, model, sysPrompt, color, thinking, id)
        if (avatarIn) {
          db.prepare('UPDATE agents SET avatar = ?1 WHERE id = ?2').run(avatarIn, id)
        }
        if (apiKeyPlain !== '') {
          const enc = (await encryptKey(apiKeyPlain)) ?? apiKeyPlain
          db.prepare('UPDATE agents SET api_key = ?1 WHERE id = ?2').run(enc, id)
        }
      }
      // key 变了要重新解一次缓存，否则旧缓存还会被用
      invalidateKeys()
      // 成员能力预设（工具白名单 + 沙箱档）：空 = 删除，回落到角色默认
      const preset = parseMemberPreset({
        sandbox: String(body.presetSandbox ?? ''),
        tools: Array.isArray(body.presetTools) ? body.presetTools : String(body.presetTools ?? '').split(/\r?\n/),
      })
      if (preset) {
        db.prepare(
          'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ).run(`memberPreset.${id}`, JSON.stringify(preset))
      } else {
        db.prepare('DELETE FROM settings WHERE key = ?1').run(`memberPreset.${id}`)
      }
      const cli = parseMemberCliConfig({
        mode: body.cliMode,
        preset: body.cliPreset,
        command: body.cliCommand,
        args: body.cliArgs,
        useMemberModel: body.cliUseMemberModel,
      })
      if (cli.mode === 'cli') {
        db.prepare(
          'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ).run(`memberCli.${id}`, JSON.stringify(cli))
      } else {
        db.prepare('DELETE FROM settings WHERE key = ?1').run(`memberCli.${id}`)
      }
      return { ok: true, id }
    },

    /** 读成员能力预设（成员编辑框初始化用）。 */
    memberPreset: async (body) => ({
      ok: true,
      preset: readMemberPreset(db, String(body.agentId ?? '')),
    }),

    /** 读成员原生 CLI 配置（成员编辑框初始化用）。 */
    memberCli: async (body) => ({
      ok: true,
      config: readMemberCliConfig(db, String(body.agentId ?? '')),
    }),

    /** 探测成员 CLI 是否可用（只跑 --version，不消耗模型额度）。 */
    memberCliProbe: async (body) => {
      const preset = String(body.preset ?? 'codex')
      const cfg = parseMemberCliConfig({
        mode: 'cli',
        preset,
        command: body.command,
        args: body.args,
      })
      const probe = await probeMemberCli(cfg)
      // ★ R5：探测顺带给出适配器信息（分层/能力/版本/是否在支持范围），设置页直接展示。
      const adapter = resolveAgentAdapter(cfg.preset)
      const verdict = adapterProbeVerdict(adapter, `${probe.output}\n${probe.error}`, probe.ok ? 0 : 1)
      return {
        ok: probe.ok,
        output: probe.output,
        error: probe.error,
        ms: probe.ms,
        preset: cfg.preset,
        command: cfg.command,
        adapter: {
          id: adapter.id,
          label: adapter.label,
          tier: adapter.tier,
          parse: adapter.parse,
          caps: adapter.caps,
          setupHint: adapter.setupHint ?? '',
          minVersion: adapter.minVersion ?? '',
          maxVersion: adapter.maxVersion ?? '',
        },
        version: verdict.version,
        supported: verdict.ok ? verdict.supported : false,
        errorCode: verdict.errorCode,
      }
    },

    /** 适配器注册表（设置页渲染 CLI 类型/能力/安装提示；不探测、不耗额度）。 */
    agentAdapters: async () => ({
      ok: true,
      adapters: ADAPTERS.filter((a) => a.tier <= 2).map((a) => ({
        id: a.id,
        label: a.label,
        tier: a.tier,
        command: a.command,
        parse: a.parse,
        caps: a.caps,
        setupHint: a.setupHint ?? '',
        minVersion: a.minVersion ?? '',
        maxVersion: a.maxVersion ?? '',
      })),
      custom: (() => {
        const c = resolveAgentAdapter('custom')
        return { id: c.id, label: c.label, tier: c.tier, setupHint: c.setupHint ?? '' }
      })(),
    }),

    /** 只写原生 CLI 配置：下拉框改完立即落库，不依赖整张成员表单的“保存”。 */
    memberCliSet: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const agentId = String(body.agentId ?? '').trim()
      if (!agentId) throw new Error('缺少 agentId')
      const cli = parseMemberCliConfig({
        mode: body.mode,
        preset: body.preset,
        command: body.command,
        args: body.args,
        useMemberModel: body.useMemberModel,
      })
      if (cli.mode === 'cli') {
        db.prepare(
          'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ).run(`memberCli.${agentId}`, JSON.stringify(cli))
      } else {
        db.prepare('DELETE FROM settings WHERE key = ?1').run(`memberCli.${agentId}`)
      }
      return { ok: true, config: cli }
    },

    agentModels: async (body) => {
      const base = String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
      if (!base) return { ok: false, error: '没有 baseUrl' }
  
      // 密钥：优先用库里已保存的；新建 AI 没保存时用前端传来的明文
      let key = String(body.apiKey ?? '').trim()
      if (!key && db && body.agentId) {
        const row = db
          .prepare("SELECT COALESCE(api_key,'') AS key FROM agents WHERE id=?1")
          .get(String(body.agentId)) as { key?: string } | undefined
        if (row?.key) key = (await decryptOne(row.key)) ?? row.key
      }
      if (!key) return { ok: false, error: '没有 API Key，无法拉取模型列表' }
  
      // 端点拼法：base 已带 /v1 就直接接 /models，否则试 {base}/models 与 {base}/v1/models
      const b = base.replace(/\/+$/, '')
      const candidates = b.endsWith('/v1') ? [`${b}/models`] : [`${b}/models`, `${b}/v1/models`]
  
      let lastErr = ''
      for (const url of candidates) {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 15000)
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            signal: ctrl.signal,
          })
          clearTimeout(timer)
          const text = await res.text()
          if (!res.ok) {
            lastErr = `HTTP ${res.status} ${text.slice(0, 120)}`
            continue
          }
          let ids: string[] = []
          try {
            const j = JSON.parse(text) as { data?: Array<{ id?: string }>; models?: Array<{ id?: string }> }
            ids = (j.data ?? j.models ?? [])
              .map((m) => String(m.id ?? '').trim())
              .filter(Boolean)
          } catch {
            lastErr = '返回的不是标准模型列表'
            continue
          }
          return { ok: true, models: ids, source: 'gateway' }
        } catch (e) {
          clearTimeout(timer)
          lastErr = String((e as Error).message ?? e)
        }
      }
      return { ok: false, error: lastErr || '拉取失败' }
    },

    agentTest: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const agentId = String(body.agentId ?? '')
      const row = db
        .prepare("SELECT COALESCE(base_url,'') AS base, COALESCE(model,'') AS model, COALESCE(api_key,'') AS key FROM agents WHERE id=?1")
        .get(agentId) as { base?: string; model?: string; key?: string } | undefined
      if (!row) throw new Error('找不到这个 AI：Query returned no rows')
      const cli = readMemberCliConfig(db, agentId)
      if (cli.mode === 'cli') {
        const probe = await probeMemberCli(cli)
        return probe.ok
          ? { ok: true, ms: probe.ms, reply: `${cli.preset} CLI · ${probe.output || cli.command}` }
          : { ok: false, ms: probe.ms, error: `CLI 不可用：${probe.error}` }
      }
      const plain = row.key ? ((await decryptOne(row.key)) ?? row.key) : ''
      if (!plain) return { ok: false, error: '这个 AI 还没配 API Key' }
      const base = (row.base ?? '').replace(/\/+$/, '')
      const model = String(row.model ?? '').trim()
      const bare = model.split('/').pop() ?? model
  
      // ── 预检：把"配置写错"和"网关不通"区分开，给出可操作的提示 ──
      //
      // 本应用全程只发 OpenAI 协议（POST {base}/chat/completions）。
      // 实测踩过的坑（2026-11-04，MiniMax 成员）：
      //   base_url = https://api.minimax.cn/anthropic/v1/messages
      //   → chatCompletionsUrl 拼出 .../messages/v1/chat/completions
      //   → 网关回 "404 page not found"，完全看不出是端点协议搞错了。
      const pre = diagnoseEndpoint(base, bare)
      if (pre) return { ok: false, status: 0, error: pre }
  
      const url = chatCompletionsUrl(base)
      const started = Date.now()
      try {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 30000)
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${plain}` },
          body: JSON.stringify({ model: bare, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
          signal: ctrl.signal,
        })
        clearTimeout(timer)
        const text = await res.text()
        const ms = Date.now() - started
        if (!res.ok) return { ok: false, ms, status: res.status, error: text.slice(0, 300) }
        let reply = ''
        try {
          const j = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> }
          reply = String(j.choices?.[0]?.message?.content ?? '')
        } catch {
          reply = text.slice(0, 200)
        }
        return { ok: true, ms, reply: reply.slice(0, 200) }
      } catch (e) {
        return { ok: false, ms: Date.now() - started, error: String((e as Error).message ?? e) }
      }
    },

    cards: (body) => {
      const gid = currentGroupId(body)
      if (!gid || !db) return []
      const members = db
        .prepare(
          `SELECT a.name AS name, COALESCE(ga.role,'') AS role, COALESCE(a.avatar_color,'') AS color,
                  COALESCE(a.avatar,'') AS avatar
           FROM group_agents ga JOIN agents a ON a.id = ga.agent_id
           WHERE ga.group_id = ?1 ORDER BY a.name`,
        )
        .all(gid) as Array<{ name: string; role: string; color: string; avatar: string }>
  
      const src = convDb(gid) ?? db
      const lastStmt = src.prepare(
        `SELECT COALESCE(content,'') AS content FROM messages
         WHERE group_id = ?1 AND COALESCE(agent_name,'') = ?2 ORDER BY created_at DESC LIMIT 1`,
      )
      const countStmt = src.prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE group_id = ?1 AND COALESCE(agent_name,'') = ?2`,
      )
  
      return members.map((m) => {
        const lastRow = lastStmt.get(gid, m.name) as { content?: string } | undefined
        const cntRow = countStmt.get(gid, m.name) as { n?: number } | undefined
        const okAvatar = m.avatar.startsWith('data:image') || m.avatar.startsWith('http')
        return {
          id: m.name,
          name: m.name,
          role: m.role,
          output: '',
          status: '待命',
          color: m.color || '#6E8BFF',
          avatar: okAvatar ? m.avatar : '',
          lastText: lastRow?.content ?? '',
          msgCount: Number(cntRow?.n ?? 0),
        }
      })
    },

    avatarResolve: async (body) => {
      let domain = String(body.domain ?? '')
      if (!domain && body.agentId && db) {
        const row = db.prepare('SELECT COALESCE(base_url,\'\') AS base FROM agents WHERE id=?1').get(
          String(body.agentId),
        ) as { base?: string } | undefined
        domain = row?.base ?? ''
      }
      if (!domain) return { ok: false, error: '没有域名/base_url' }
      const host = domain.replace(/^https:\/\//, '').replace(/^http:\/\//, '').split('/')[0] ?? ''
      if (!host) return { ok: false, error: '解析不出域名' }
  
      // 已知厂商：API 域名没有站点图标，换到产品域名
      const productHost = avatarProductHost(host)
  
      const candidates = [
        `https://${productHost}/favicon.ico`,
        `https://${productHost}/apple-touch-icon.png`,
        `https://${productHost}/favicon.png`,
        `https://favicon.im/${productHost}?larger=true`,
        `https://${host}/favicon.ico`,
      ]
      // ── 候选顺序有讲究 ──
      // 直连厂商站点的图标优先：快（100~500ms）且是真图标。
      // favicon.im 放最后：它慢（实测 5.7 秒），
      // 而且对**任何**域名都返回 200 + 一个灰色首字母占位 SVG —— 对不存在的域名也"成功"，
      // 拿它当兜底等于把"没抓到"伪装成"抓到了"（界面显示的还是首字母，占位置）。
      //
      // ⚠️ 但 deepseek 例外：chat.deepseek.com 的所有 /favicon.* 都返回 **HTML 页面**
      //   （SPA 的 index.html 回退，8548 字节），直连根本拿不到图标，
      //   只有 favicon.im 能给出真图 —— 所以直连失败后仍然要试它。
      const direct = candidates.filter((u) => !u.includes('favicon.im'))
      const fallback = candidates.filter((u) => u.includes('favicon.im'))
      for (const url of [...direct, ...fallback]) {
        try {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 6000)
          const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' })
          clearTimeout(timer)
          if (!res.ok) continue
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.length < 24) continue
          const kind = avatarMimeOf(buf)
          if (!kind) continue
          // ICO → PNG：ICO 内嵌的是未压缩 32bit BGRA 的 BMP，
          // 在 border-radius:50% 的圆形裁切下容易有边缘锯齿/黑边，
          // 而且 data URL 体积比同等 PNG 大好几倍（实测 15086B ICO → 1405B PNG）。
          // 转成 PNG 后所有浏览器 100% 支持，透明通道也正确。
          const payload = kind === 'image/x-icon' ? icoToPng(buf) : null
          const finalKind = payload ? 'image/png' : kind
          const finalBuf = payload ?? buf
          // ★ 字段名必须是 avatar（Rust 契约，BridgeHandler.cs:395）：
          //   data = new { ok = true, domain, bytes = bytes.Length, avatar = dataUrl }
          // 之前这里写成了 data，前端读的是 d.avatar → 抓到头像也不显示。
          const dataUrl = `data:${finalKind};base64,${finalBuf.toString('base64')}`
          // ★ 抓完立刻写库（Rust 版也是这么做的：ag.Avatar = dataUrl; SaveAgent(ag)）
          //   不写库的话只是前端本地 state，刷新/重启就没了。
          const agentId = String(body.agentId ?? '')
          if (agentId && db) {
            try {
              db.prepare('UPDATE agents SET avatar=?1 WHERE id=?2').run(dataUrl, agentId)
            } catch {
              /* 写库失败不影响本次返回 */
            }
          }
          return { ok: true, domain: productHost, url, avatar: dataUrl, bytes: finalBuf.length }
        } catch {
          /* 这个候选拿不到，试下一个 */
        }
      }
      return { ok: false, domain: productHost, error: '没抓到图标' }
    },
  }
}
