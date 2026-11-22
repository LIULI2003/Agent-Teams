/**
 * 规划轮的 JSON 解析。
 *
 * ★ 为什么要单独抽出来：
 *   这两个函数是**纯函数**（输入文本 → 输出 JSON 或 null），
 *   但之前它们埋在 server.ts 里 —— server.ts 一被 import 就会起服务，
 *   所以：
 *   · 单测跑不了（要起整个后端）
 *   · 探针也没法单独验证"换人接手后模型到底吐了什么"
 *
 * 抽出来之后：
 *   · .run/test-plan-json.mjs 可以直接测边界
 *   · .run/probe-plan-failover.ts 可以复用**完全相同**的解析逻辑
 *   （避免"探针说解析没问题、实际后端解析出问题"这种自欺欺人）
 */

/**
 * 抢救被截断的规划 JSON。
 *
 * 能救什么：
 *   · "reply" 字段 —— 哪怕后面 tasks 被截断，负责人自己的答复往往已经写完
 *   · 已完整的 task —— 每个 task 是一个独立对象，逐个扫出来
 *
 * 为什么要做：规划轮失败会触发"严格提示轮"，那是**又一次完整的模型往返**
 * （含思考），往往同样被截断 —— 于是用户等两轮时间还是拿不到结果。
 * 能本地救回来就不要再花一次往返。
 */
export function salvageTruncatedJson(text: string): Record<string, unknown> | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fence ? fence[1] : text

  // ① 捞 "reply"（允许值里含转义引号）
  const reply = /"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)
  let replyText = ''
  if (reply) {
    try {
      replyText = JSON.parse(`"${reply[1]}"`) as string
    } catch {
      replyText = reply[1].replace(/\\(["\\/bfnrt])/g, '$1')
    }
  }

  // ② 捞出已完整的 task 对象（逐个扫，扫到不完整的就停）
  const tasks: Array<Record<string, unknown>> = []
  const taskRe = /\{\s*"id"\s*:\s*"[^"]*"\s*,\s*"to"\s*:/g
  let m: RegExpExecArray | null
  while ((m = taskRe.exec(raw)) !== null) {
    const objStart = m.index
    // 从 objStart 起扫一个完整对象
    let depth = 0
    let inStr = false
    let esc = false
    let end = -1
    for (let i = objStart; i < raw.length; i++) {
      const c = raw[i]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') inStr = true
      else if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) break // 后面还有不完整的 task，停止
    try {
      const obj = JSON.parse(raw.slice(objStart, end + 1)) as Record<string, unknown>
      if (obj && (obj.to || obj.ask || obj.task)) tasks.push(obj)
    } catch {
      break
    }
  }

  if (!replyText && tasks.length === 0) return null
  return { reply: replyText, tasks }
}

/** 从模型输出里抠出第一个 JSON 对象（容忍 ```json 包裹与前后废话） */
export function extractJson(text: string): Record<string, unknown> | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fence ? fence[1] : text
  const start = raw.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < raw.length; i++) {
    const c = raw[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(start, i + 1)) as Record<string, unknown>
        } catch {
          return null
        }
      }
    }
  }
  return null
}
