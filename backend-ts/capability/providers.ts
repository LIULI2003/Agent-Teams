/**
 * 厂商目录：AI 管理面板的 BaseUrl / 模型下拉框数据源。
 *
 * ── 为什么要有这个 ────────────────────────────────────────────────
 * 用户手填 BaseUrl + 模型名，踩过的坑（2026-11-04 实测）：
 *   · BaseUrl 填成 Anthropic 端点（/anthropic/v1/messages）→ 404
 *   · 模型名填厂商名（MiniMax 而不是 MiniMax-M3）→ 400
 *   · 智谱 baseUrl 是 /api/paas/v4（不是 /v1）→ 拼接逻辑容易拼错
 *   · 同一个厂商有多个模型（kimi 6 个、glm 12 个），手填没法切换
 *
 * ── 数据从哪来 ───────────────────────────────────────────────────
 * ① 引擎内置的权威目录：pi-ai 的 dist/providers/data/*.json（41 个厂商，
 *    每个模型带 baseUrl / 成本 / 思考档位映射）。本模块直接读它，
 *    引擎升级就自动跟着更新，不用手抄。
 * ② 实测各网关 GET /models 的真实列表（2026-11-04 打过 5 个厂商的密钥）。
 * ③ 厂商官方文档（智谱 docs.bigmodel.cn 确认 OpenAI 协议端点是 /api/paas/v4）。
 *
 * 运行时还可随时调 agentModels 命令从网关拉真实列表兜底
 * （厂商上新/下架模型时不用等本目录更新）。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/** 目录里的一个模型 */
export interface CatalogModel {
  /** 真实 model id，填到请求里的那个 */
  id: string
  /** 给人看的名字 */
  name: string
  /** 是否是推理模型（有思维链，思考 token 按输出计费） */
  reasoning: boolean
}

/** 目录里的一个厂商 */
export interface CatalogProvider {
  /** 稳定 id（小写 kebab），用于前端联动 */
  id: string
  /** 显示名 */
  label: string
  /** OpenAI 兼容端点（到版本段为止，不含 /chat/completions） */
  baseUrl: string
  /** 该厂商的模型清单 */
  models: CatalogModel[]
}

/**
 * 国内常用厂商的展示名与说明。
 * 只列 OpenAI 兼容协议 —— 本应用全程只发 OpenAI 协议
 * （POST {base}/chat/completions，role 用 system）。
 */
const PROVIDER_META: Record<
  string,
  { label: string; baseUrl?: string; aliases?: string[]; note?: string }
> = {
  deepseek: { label: 'DeepSeek 深度求索' },
  'moonshotai-cn': { label: 'Kimi 月之暗面（国内）', aliases: ['kimi', 'moonshot'] },
  'moonshotai': { label: 'Kimi 月之暗面（国际）' },
  'kimi-coding': { label: 'Kimi Coding 编程套餐' },
  zai: {
    label: '智谱 GLM（国际站）',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    aliases: ['glm', 'zhipu', 'z.ai'],
  },
  'zai-coding-cn': { label: '智谱 GLM Coding（国内）' },
  'qwen-token-plan-cn': {
    label: '阿里云百炼（国内）',
    baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    aliases: ['qwen', 'dashscope', 'aliyun', 'bailian'],
  },
  'qwen-token-plan': { label: '阿里云百炼（国际）' },
  minimax: { label: 'MiniMax（国际）', aliases: ['minimax-cn'] },
  'minimax-cn': { label: 'MiniMax（国内）', baseUrl: 'https://api.minimax.cn/v1' },
  xiaomi: { label: '小米 MiMo' },
  'ant-ling': { label: '蚂蚁 Ling / Ring' },
  openrouter: { label: 'OpenRouter 聚合' },
  together: { label: 'Together AI' },
  groq: { label: 'Groq 极速推理' },
  fireworks: { label: 'Fireworks AI' },
  cerebras: { label: 'Cerebras 极速推理' },
  nvidia: { label: 'NVIDIA NIM' },
  'huggingface': { label: 'HuggingFace 路由' },
  'opencode-go': { label: 'OpenCode Go 聚合' },
  'opencode': { label: 'OpenCode 聚合' },
}

/** 厂商 id 别名 → 规范 id */
const ALIAS_MAP = (() => {
  const m = new Map<string, string>()
  for (const [id, meta] of Object.entries(PROVIDER_META)) {
    m.set(id, id)
    for (const a of meta.aliases ?? []) m.set(a.toLowerCase(), id)
  }
  return m
})()

/** 找 pi-ai 的厂商数据目录 */
function findPiAiDataDir(root: string): string | null {
  const candidates = [
    join(root, 'Release', 'dsh-runtime', 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data'),
    join(root, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data'),
  ]
  for (const c of candidates) if (existsSync(c)) return c
  // 再往上找两级（项目可能在子目录里）
  let dir = root
  for (let i = 0; i < 4; i++) {
    const p = join(dir, 'Release', 'dsh-runtime', 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
    if (existsSync(p)) return p
    dir = join(dir, '..')
  }
  return null
}

/**
 * 从 pi-ai 的 data/*.json 里读出厂商目录。
 *
 * 只收 openai-completions 协议 —— 本应用只发这个协议。
 * anthropic-messages / bedrock-converse 那些列出来也用不了。
 */
function readFromPiAi(root: string): CatalogProvider[] {
  const dir = findPiAiDataDir(root)
  if (!dir) return []
  const out = new Map<string, CatalogProvider>()
  let files: string[] = []
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== '.manifest.json')
  } catch {
    return []
  }
  for (const f of files) {
    let json: Record<string, unknown>
    try {
      json = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>
    } catch {
      continue
    }
    for (const [api, models] of Object.entries(json)) {
      if (api !== 'openai-completions') continue
      if (!models || typeof models !== 'object') continue
      for (const m of Object.values(models as Record<string, unknown>)) {
        const mm = m as {
          id?: string
          name?: string
          baseUrl?: string
          provider?: string
          reasoning?: boolean
        }
        if (!mm?.id || !mm?.baseUrl) continue
        const prov = mm.provider ?? f.replace('.json', '')
        // 同一个厂商可能有多个 baseUrl（国内/国际/编程套餐），按 baseUrl 分组
        const key = `${prov}|${mm.baseUrl}`
        const meta = PROVIDER_META[prov]
        const entry = out.get(key)
        const model: CatalogModel = {
          id: mm.id,
          name: mm.name ?? mm.id,
          reasoning: mm.reasoning === true,
        }
        if (entry) {
          if (!entry.models.some((x) => x.id === model.id)) entry.models.push(model)
        } else {
          out.set(key, {
            id: prov,
            label: meta?.label ?? prov,
            baseUrl: meta?.baseUrl ?? mm.baseUrl,
            models: [model],
          })
        }
      }
    }
  }
  return [...out.values()]
}

/**
 * 内置兜底目录：pi-ai 数据目录读不到时用这份。
 * 数据来自 2026-11-04 实测各网关 GET /models 的真实响应。
 */
const FALLBACK: CatalogProvider[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 深度求索',
    baseUrl: 'https://api.deepseek.com',
    models: [
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', reasoning: true },
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', reasoning: true },
    ],
  },
  {
    id: 'moonshotai-cn',
    label: 'Kimi 月之暗面（国内）',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: [
      { id: 'kimi-k3', name: 'Kimi K3', reasoning: true },
      { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', reasoning: true },
      { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro HighSpeed', reasoning: true },
      { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', reasoning: true },
      { id: 'kimi-k2.7-code-highspeed', name: 'Kimi K2.7 Code HighSpeed', reasoning: true },
      { id: 'kimi-k2.6', name: 'Kimi K2.6', reasoning: true },
    ],
  },
  {
    id: 'zai-cn',
    label: '智谱 GLM（国内）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: [
      { id: 'glm-5.3', name: 'GLM-5.3', reasoning: true },
      { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', reasoning: true },
      { id: 'glm-5.3-flashx', name: 'GLM-5.3-FlashX', reasoning: true },
      { id: 'glm-5.2', name: 'GLM-5.2', reasoning: true },
      { id: 'glm-5.1', name: 'GLM-5.1', reasoning: true },
      { id: 'glm-5-turbo', name: 'GLM-5-Turbo', reasoning: true },
      { id: 'glm-5', name: 'GLM-5', reasoning: true },
      { id: 'glm-4.7', name: 'GLM-4.7', reasoning: true },
      { id: 'glm-4.6', name: 'GLM-4.6', reasoning: true },
      { id: 'glm-4.5', name: 'GLM-4.5', reasoning: false },
      { id: 'glm-4.5-air', name: 'GLM-4.5-Air', reasoning: false },
    ],
  },
  {
    id: 'qwen-token-plan-cn',
    label: '阿里云百炼（国内）',
    baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    models: [
      { id: 'qwen3.8-max', name: 'Qwen3.8 Max', reasoning: true },
      { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', reasoning: true },
      { id: 'qwen3.7-max', name: 'Qwen3.7 Max', reasoning: true },
      { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', reasoning: true },
      { id: 'qwen3.7-flash', name: 'Qwen3.7 Flash', reasoning: true },
      { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', reasoning: true },
      { id: 'qwen3.6-flash', name: 'Qwen3.6 Flash', reasoning: true },
      { id: 'glm-5.3', name: 'GLM-5.3（百炼）', reasoning: true },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro（百炼）', reasoning: true },
      { id: 'kimi-k3', name: 'Kimi K3（百炼）', reasoning: true },
    ],
  },
  {
    id: 'minimax-cn',
    label: 'MiniMax（国内）',
    baseUrl: 'https://api.minimax.cn/v1',
    models: [
      { id: 'MiniMax-M3', name: 'MiniMax M3', reasoning: true },
      { id: 'MiniMax-M3.1-Flash', name: 'MiniMax M3.1 Flash', reasoning: false },
    ],
  },
]

/**
 * 补充模型清单：pi-ai 目录可能落后于网关（厂商上新模型）。
 *
 * 2026-11-04 实测发现：Moonshot 网关的 /models 返回 6 个模型，
 * 其中 kimi-k3.1-pro / kimi-k3.1-pro-highspeed 在 pi-ai 目录里没有。
 * 这些是**网关实测**的结果，比内置目录新，所以要补进去。
 *
 * key 是 baseUrl（去掉末尾斜杠），value 是要补的模型。
 */
const EXTRA_MODELS: Record<string, CatalogModel[]> = {
  'https://api.moonshot.cn/v1': [
    { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', reasoning: true },
    { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro HighSpeed', reasoning: true },
  ],
  'https://api.moonshot.ai/v1': [
    { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', reasoning: true },
    { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro HighSpeed', reasoning: true },
  ],
  'https://open.bigmodel.cn/api/paas/v4': [
    { id: 'glm-5.3-flashx', name: 'GLM-5.3-FlashX', reasoning: true },
    { id: 'glm-5.3-flashx-legal', name: 'GLM-5.3-FlashX-Legal', reasoning: true },
    { id: 'glm-4.5-air', name: 'GLM-4.5-Air', reasoning: false },
  ],
  'https://maas.qianwenaiapi.com/compatible-mode/v1': [
    { id: 'qwen3.8-max-0902', name: 'Qwen3.8 Max 0902', reasoning: true },
    { id: 'qwen3.8-27b', name: 'Qwen3.8 27B', reasoning: true },
    { id: 'qwen3.6-27b', name: 'Qwen3.6 27B', reasoning: true },
    { id: 'qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B', reasoning: true },
    { id: 'qwen3-coder-flash', name: 'Qwen3 Coder Flash', reasoning: false },
    { id: 'qwen3-vl-plus', name: 'Qwen3 VL Plus', reasoning: false },
  ],
  'https://dashscope.aliyuncs.com/compatible-mode/v1': [
    { id: 'qwen3.8-max', name: 'Qwen3.8 Max', reasoning: true },
    { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', reasoning: true },
    { id: 'qwen3.7-max', name: 'Qwen3.7 Max', reasoning: true },
    { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', reasoning: true },
    { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', reasoning: true },
    { id: 'qwen3.6-flash', name: 'Qwen3.6 Flash', reasoning: true },
    { id: 'qwen3-coder-flash', name: 'Qwen3 Coder Flash', reasoning: false },
    { id: 'qwen3-vl-plus', name: 'Qwen3 VL Plus', reasoning: false },
  ],
  'https://api.minimax.cn/v1': [
    { id: 'MiniMax-M3.1-Flash', name: 'MiniMax M3.1 Flash', reasoning: false },
  ],
}

/**
 * 国产厂商补录：pi-ai 目录里没有，但国内用户常用的 OpenAI 兼容端点。
 *
 * 2026-11-04 逐个实测过 GET {base}/models：
 *   火山方舟 / 阶跃星辰 / 百川 / 讯飞星火 / 硅基流动 / 阿里百炼(dashscope)
 *   → 全部 401（端点存在，只是要 key），说明地址是对的。
 *
 * ⚠ 刻意**不收录**的两个：
 *   · 零一万物 api.lingyiwanwu.com → 实测 **410 Gone**，端点已下线
 *   · Anthropic 官方 api.anthropic.com → Anthropic 协议，
 *     本应用只发 OpenAI 协议，填了必 404（见 diagnoseEndpoint）
 */
const EXTRA_PROVIDERS: CatalogProvider[] = [
  {
    id: 'doubao',
    label: '豆包 火山方舟',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [
      { id: 'doubao-seed-2-0-pro-260215', name: '豆包 Seed 2.0 Pro', reasoning: true },
      { id: 'doubao-seed-2-0-lite-260428', name: '豆包 Seed 2.0 Lite', reasoning: false },
      { id: 'doubao-seed-2-0-code-preview-260215', name: '豆包 Seed 2.0 Code', reasoning: true },
      { id: 'doubao-seed-2-0-mini-260428', name: '豆包 Seed 2.0 Mini', reasoning: false },
    ],
  },
  {
    id: 'stepfun',
    label: '阶跃星辰',
    baseUrl: 'https://api.stepfun.com/v1',
    models: [
      { id: 'step-3.5-flash', name: 'Step 3.5 Flash', reasoning: false },
      { id: 'step-3.5-flash-preview', name: 'Step 3.5 Flash Preview', reasoning: false },
      { id: 'step-2-16k', name: 'Step 2 16K', reasoning: false },
    ],
  },
  {
    id: 'baichuan',
    label: '百川智能',
    baseUrl: 'https://api.baichuan-ai.com/v1',
    models: [
      { id: 'Baichuan4', name: 'Baichuan4', reasoning: false },
      { id: 'Baichuan4-Air', name: 'Baichuan4-Air', reasoning: false },
    ],
  },
  {
    id: 'spark',
    label: '讯飞星火',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    models: [
      { id: 'xhmax', name: '星火 XhMax', reasoning: false },
      { id: 'xhmax-lite', name: '星火 XhMax Lite', reasoning: false },
      { id: 'xhcoder', name: '星火 XhCoder', reasoning: false },
    ],
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: [
      { id: 'deepseek-ai/DeepSeek-V4-Pro', name: 'DeepSeek V4 Pro', reasoning: true },
      { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek R1', reasoning: true },
      { id: 'Qwen/Qwen3-235B-A22B', name: 'Qwen3 235B-A22B', reasoning: false },
      { id: 'THUDM/GLM-4-9B-Chat', name: 'GLM-4 9B Chat', reasoning: false },
    ],
  },
  {
    id: 'dashscope',
    label: '阿里云百炼 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      { id: 'qwen3.8-max', name: 'Qwen3.8 Max', reasoning: true },
      { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', reasoning: true },
      { id: 'qwen3.7-max', name: 'Qwen3.7 Max', reasoning: true },
      { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', reasoning: true },
      { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', reasoning: true },
      { id: 'qwen3.6-flash', name: 'Qwen3.6 Flash', reasoning: true },
      { id: 'qwen3-coder-flash', name: 'Qwen3 Coder Flash', reasoning: false },
      { id: 'qwen3-vl-plus', name: 'Qwen3 VL Plus', reasoning: false },
    ],
  },
  {
    id: 'qianfan',
    label: '文心一言 百度千帆',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    models: [
      { id: 'ernie-5.0', name: 'ERNIE 5.0', reasoning: true },
      { id: 'ernie-4.5-turbo-128k', name: 'ERNIE 4.5 Turbo 128K', reasoning: false },
      { id: 'ernie-speed', name: 'ERNIE Speed', reasoning: false },
    ],
  },
]

/**
 * 下拉框里单个厂商最多列多少个模型。
 * openrouter 有 381 个、huggingface 78 个 —— 全塞进下拉框没法用。
 * 超出的部分让用户用「从网关拉」按钮实时获取。
 */
export const MAX_MODELS_PER_PROVIDER = 60

/**
 * baseUrl 里带 {占位符} 的厂商要过滤掉
 * （如 cloudflare-ai-gateway 需要填账号 id，不是填个地址就能用的）。
 */
function hasPlaceholder(baseUrl: string): boolean {
  return /\{[^}]+\}/.test(baseUrl)
}

/** 缓存：目录读一次就够（引擎升级才会变） */
let cached: CatalogProvider[] | null = null

/** 拿到厂商目录 */
export function providerCatalog(root: string): CatalogProvider[] {
  if (cached) return cached
  let list = readFromPiAi(root)
  if (!list.length) list = FALLBACK

  // 过滤掉 baseUrl 里带 {占位符} 的厂商（需要账号 id 之类，不是填地址就能用）
  list = list.filter((p) => !hasPlaceholder(p.baseUrl))

  // 补上兜底目录里独有的厂商（pi-ai 目录里没有的，比如百炼的 maas 端点别名）
  for (const fb of FALLBACK) {
    if (!list.some((p) => p.baseUrl === fb.baseUrl)) list.push(fb)
  }

  // 补上国产厂商（pi-ai 目录里没有的，但国内用户常用）
  for (const ep of EXTRA_PROVIDERS) {
    const hit = list.find((p) => p.baseUrl === ep.baseUrl)
    if (!hit) {
      list.push({ ...ep, models: [...ep.models] })
      continue
    }
    for (const m of ep.models) {
      if (!hit.models.some((x) => x.id === m.id)) hit.models.push(m)
    }
  }

  // 补上「网关实测有、内置目录没有」的模型
  for (const p of list) {
    const extra = EXTRA_MODELS[p.baseUrl.replace(/\/+$/, '')]
    if (!extra) continue
    for (const m of extra) {
      if (!p.models.some((x) => x.id === m.id)) p.models.push(m)
    }
  }

  // 排序：先国内常用，再按 label
  const order = Object.keys(PROVIDER_META)
  list.sort((a, b) => {
    const ia = order.indexOf(a.id)
    const ib = order.indexOf(b.id)
    const ra = ia === -1 ? 999 : ia
    const rb = ib === -1 ? 999 : ib
    if (ra !== rb) return ra - rb
    return a.label.localeCompare(b.label, 'zh-CN')
  })

  // 每个厂商的模型按 label 排
  for (const p of list) p.models.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

  cached = list
  return list
}

/**
 * 按 baseUrl 猜厂商（用户已经填过 baseUrl 时，用来反推该显示哪些模型）。
 * 匹配规则：忽略末尾斜杠、忽略大小写；先精确、再前缀包含。
 */
export function providerByBaseUrl(root: string, baseUrl: string): CatalogProvider | null {
  const b = String(baseUrl ?? '').trim().replace(/\/+$/, '').toLowerCase()
  if (!b) return null
  const list = providerCatalog(root)
  // 精确匹配
  for (const p of list) if (p.baseUrl.replace(/\/+$/, '').toLowerCase() === b) return p
  // 主机名匹配（路径可能带兼容前缀）
  const hostOf = (u: string) => {
    try {
      return new URL(u).host.toLowerCase()
    } catch {
      return u.split('/')[0].toLowerCase()
    }
  }
  const bh = hostOf(b)
  let fallback: CatalogProvider | null = null
  for (const p of list) {
    const ph = hostOf(p.baseUrl)
    if (ph !== bh) continue
    if (p.baseUrl.replace(/\/+$/, '').toLowerCase() === b) return p
    if (!fallback) fallback = p
  }
  return fallback
}

/**
 * 按模型名猜厂商（只填了模型名、还没填 baseUrl 时用）。
 * 命中规则：模型 id 全等优先，其次忽略大小写的前缀匹配。
 */
export function providerByModel(root: string, model: string): CatalogProvider | null {
  const m = String(model ?? '').trim().toLowerCase()
  if (!m) return null
  const list = providerCatalog(root)
  for (const p of list) {
    if (p.models.some((x) => x.id.toLowerCase() === m)) return p
  }
  // 多个厂商都有同名的（如 glm-5.3 智谱和百炼都有）→ 取第一个，但用别名表优先
  for (const p of list) {
    if (p.models.some((x) => x.id.toLowerCase().startsWith(m))) return p
  }
  return null
}

/** 别名 → 规范厂商 id（前端「厂商」下拉的 value 用它） */
export function canonicalProviderId(id: string): string {
  return ALIAS_MAP.get(String(id ?? '').toLowerCase()) ?? id
}
