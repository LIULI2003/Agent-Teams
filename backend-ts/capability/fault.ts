/**
 * 网关故障分类
 *
 * 为什么需要它：
 *
 * 2026-11-04 实测到一个要命的问题 —— kimi 的网关返回
 *   status=429
 *   body  = {"error":{"message":"Your account org-xxx is suspended due to
 *            insufficient balance, please recharge your account or check your
 *            plan and billing details","type":"exceeded_current_quota_error"}}
 *
 * 而 humanize() 只看 `low.includes('429')` → 判成"被服务商限流（每分钟请求数限制），稍等再试"。
 *
 * 这是**误诊**：余额不足跟限流是两回事，等再久也不会好（要充值）。
 * 更要命的是它把整轮工作带死了 —— 负责人（kimi）这一轮调用失败，
 * 工作模式直接结束，用户只看到一句"模型调用失败"，其他 4 个成员一个都没动。
 *
 * 所以这里做两件事：
 *   ① 把错误分成"能不能靠重试/换人解决"的几类（决定要不要故障转移）
 *   ② 给出人话提示（区分"等一等"和"去充值"）
 *
 * 关键区分：
 *   · balance / auth  → 这个成员的网关**不可用**，重试没用，要换人（或用户去充值）
 *   · ratelimit       → 限流，**可以**退避重试，也可以换人更快
 *   · timeout / 5xx   → 瞬时故障，换人重试有意义
 *   · 其他            → 判不出来，当作不可转移（保守：宁可原样报错，也不要莫名换人）
 */

/** 故障类别 */
export type FaultKind =
  /** 余额不足 / 账户被挂起 —— 等没用，要充值 */
  | 'balance'
  /** 每分钟请求数限制 —— 等一会就好 */
  | 'ratelimit'
  /** 鉴权失败（Key 无效/过期）—— 等没用，要换 Key */
  | 'auth'
  /** 超时 / 网络抖动 —— 瞬时，换人重试有意义 */
  | 'timeout'
  /** 上游 5xx / 过载 —— 瞬时，换人重试有意义 */
  | 'server'
  /** 判不出来 */
  | 'unknown'

/**
 * 从原始错误里判定故障类别。
 *
 * raw 是引擎/网关返回的原始文本，可能形如：
 *   `429: {"error":{"message":"...insufficient balance...","type":"exceeded_current_quota_error"}}`
 *   `{"error":{"message":"Your account ... is suspended due to insufficient balance..."}}`
 *   `rate_limit_error: ...`
 *
 * ★ 判定顺序很重要：**余额/欠费必须排在 429 前面**。
 *   实测 kimi 的余额不足就是用 429 + exceeded_current_quota_error 表达的，
 *   先判 429 就会误判成"限流，稍等再试"，而余额不足是等不好的。
 */
export function classifyFault(raw: string): FaultKind {
  const s = String(raw ?? '')
  if (!s.trim()) return 'unknown'
  const low = s.toLowerCase()

  // ① 余额 / 配额 / 账户停机（要在 429 之前判）
  if (
    low.includes('insufficient balance') ||
    low.includes('exceeded_current_quota') ||
    low.includes('quota_exceeded') ||
    low.includes('insufficient_quota') ||
    low.includes('余额不足') ||
    low.includes('额度不足') ||
    low.includes('账户已挂起') ||
    low.includes('suspended') ||
    low.includes('recharge') ||
    low.includes('arrears') ||
    low.includes('billing')
  ) {
    return 'balance'
  }

  // ② 鉴权（也要在 429 前面：有的网关用 401/403 表达，也有用 429 表达的）
  if (
    low.includes('auth: 401') ||
    low.includes('invalid_authentication') ||
    low.includes('invalid_api_key') ||
    low.includes('invalid api key') ||
    // 有的网关写成 "Invalid API-key provided"（连字符）
    low.includes('invalid api-key') ||
    low.includes('incorrect api key') ||
    low.includes('incorrect_api_key') ||
    low.includes('unauthorized') ||
    low.includes('令牌已过期') ||
    low.includes('缺少 api key') ||
    low.includes('missing_credential')
  ) {
    return 'auth'
  }

  // ③ 限流
  if (
    low.includes('rate_limit') ||
    low.includes('ratelimit') ||
    low.includes('too many requests') ||
    low.includes('429') ||
    low.includes('请求过于频繁') ||
    low.includes('每分钟请求数限制')
  ) {
    return 'ratelimit'
  }

  // ④ 超时 / 网络
  //
  // ★ 这里是实测踩到的坑：连不上的网关，引擎回来的不是 429、也不是 5xx，
  //   而是 `dsh: TRANSPORT: Connection error.`（外加 DNS 失败时的
  //   `fetch failed` / `ENOTFOUND`）。
  //   漏掉这一类 → 判成 unknown → 不换人 → 整轮照样死在第一个成员上。
  if (
    low.includes('timeout') ||
    low.includes('timed out') ||
    low.includes('etimedout') ||
    low.includes('econnreset') ||
    low.includes('econnrefused') ||
    low.includes('enotfound') ||
    low.includes('eai_again') ||
    low.includes('getaddrinfo') ||
    low.includes('socket hang up') ||
    low.includes('network error') ||
    // 实测：dsh 引擎对连不上的网关就是这个说法
    low.includes('connection error') ||
    low.includes('transport:') ||
    low.includes('fetch failed') ||
    low.includes('请求超时') ||
    low.includes('网络')
  ) {
    return 'timeout'
  }

  // ⑤ 上游 5xx / 过载
  if (
    low.includes('500') ||
    low.includes('502') ||
    low.includes('503') ||
    low.includes('504') ||
    low.includes('internal server error') ||
    low.includes('bad gateway') ||
    low.includes('service unavailable') ||
    low.includes('overloaded') ||
    low.includes('server_error')
  ) {
    return 'server'
  }

  return 'unknown'
}

/**
 * 这个故障该不该"换一个成员顶上"？
 *
 * 判据是**这个成员的网关是不是暂时/长期不可用**：
 *   · 余额不足 → 换个成员（换个账号）就能干活
 *   · 限流     → 换个成员更快
 *   · 超时/5xx → 换个成员重试
 *   · 鉴权失败 → 换个成员（别的 Key 可能是好的）
 *   · unknown  → **不换**。判不出来的时候贸然换人，会把"模型只是没写好"
 *                这类正常的失败变成"整轮换人乱套"，反而更糟。
 */
export function isFailoverWorthwhile(kind: FaultKind): boolean {
  return kind === 'balance' || kind === 'ratelimit' || kind === 'timeout' || kind === 'server' || kind === 'auth'
}

/** 给用户看的一句话 */
export function describeFault(kind: FaultKind, raw: string): string {
  switch (kind) {
    case 'balance':
      return '账号余额不足或已被服务商挂起（这个成员的网关不可用）'
    case 'ratelimit':
      return '被服务商限流（每分钟请求数限制）'
    case 'auth':
      return 'API Key 无效或已过期'
    case 'timeout':
      return '请求超时（网络或上游过慢）'
    case 'server':
      return '上游服务异常或过载'
    default:
      return String(raw ?? '').trim().slice(0, 200) || '未知错误'
  }
}

/**
 * 本轮某个成员的故障记录（故障账本的一条）。
 *
 * 为什么要有"账本"：故障转移不能只试一次替补。
 * 实测（2026-11-04）GLM 的账户余额不足（429 / code 1113），
 * 如果替补只是"随便挑一个"，挑到 GLM 就等于整轮白死 ——
 * 实际上 deepseek / kimi / Qwen / MiniMax 都是好的。
 *
 * 所以每换一个失败就记一条，最后能回答三个问题：
 *   · 谁干了活（actualOwner）
 *   · 谁没干成、为什么（faultLedger）
 *   · 是不是所有人都不行了（→ 该给用户行动建议，而不是干巴巴一句"调用失败"）
 */
export interface FaultRecord {
  /** 成员名（给用户看） */
  member: string
  kind: FaultKind
  /** 人话描述（长的那种） */
  desc: string
  /** 原始错误（截断后，用于排查） */
  raw: string
  /**
   * 短标签（汇总时用，一句话几个字）。
   *
   * 为什么需要它：探测已经知道具体是"域名解析失败"还是"连接被拒绝"，
   * 光用 kind 映射出来的"请求超时"会把这两种情况说成同一件事 ——
   * 而它们的修法完全不同（一个是地址写错了，一个是网络不通）。
   */
  short?: string
}

/** 短标签：汇总时一句话只占几个字 */
export function shortFault(kind: FaultKind): string {
  switch (kind) {
    case 'balance':
      return '余额不足'
    case 'ratelimit':
      return '被限流'
    case 'auth':
      return 'Key 无效'
    case 'timeout':
      return '请求超时'
    case 'server':
      return '上游异常'
    default:
      return '未知错误'
  }
}

/**
 * 把这一轮的故障整理成一段给用户看的说明。
 *
 * exhausted = 所有候选成员都试过了还是不行 → 追加行动建议。
 *
 * 设计原则：**用户必须看得见团队干了什么**。
 * 之前替补也失败时，聊天里只剩一句"（模型调用失败：…）"，
 * 看起来像是系统压根没尝试换人 —— 实际上它换过了，只是替补也不可用。
 */
export function summarizeFailures(records: FaultRecord[], exhausted = false): string {
  if (!records.length) return ''
  const first = records[0]
  if (records.length === 1) {
    return `（${first.member} 的网关这会儿不可用：${first.desc}）`
  }
  const rest = records
    .slice(1)
    .map((r) => `${r.member} ${r.short ?? shortFault(r.kind)}`)
    .join('、')
  const tail = exhausted
    ? '；这一轮所有可用成员的网关都用不了。请到「设置 → 模型」检查余额或网关地址，处理完后再发一次同样的需求（或直接说「继续」），我会重新规划接着干。'
    : ''
  return `（${first.member} 的网关这会儿不可用：${first.desc}；已依次尝试 ${rest}，也都不可用${tail}）`
}

/**
 * 从引擎返回的 result 里取原始错误文本。
 *
 * 引擎有三条通道，返回的 error 字段位置不一样：
 *   · inproc: { ok, text, error }
 *   · sdk:    { ok, text, error }
 *   · headless:{ ok, text, error }
 * 统一在这里抽出来，供 classifyFault 用。
 *
 * ★ 优先读 `rawError`：
 *   callMember 返回的 `text` 是 **humanize 之后**的人话（"上游服务异常或过载"），
 *   信息已经失真 —— 拿它做分类会把 5xx 判成 unknown（不认识"过载"这个词），
 *   于是"该不该换人"的判断就错了。rawError 才是原始报文。
 */
export function rawErrorOf(
  res: { ok?: boolean; error?: string | null; text?: string; rawError?: string } | null | undefined,
): string {
  if (!res) return ''
  const raw = String(res.rawError ?? '').trim()
  if (raw) return raw
  const e = String(res.error ?? '').trim()
  if (e) return e
  // 有些通道把错误写进 text（形如"（模型调用失败：…）"）
  const t = String(res.text ?? '')
  const m = /模型调用失败[：:]\s*([\s\S]*?)[）)]\s*$/.exec(t)
  return m ? m[1].trim() : ''
}
