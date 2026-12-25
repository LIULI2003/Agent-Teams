/**
 * 插话（steer）的公共逻辑（2026-12-24）
 *
 * 插话 = 用户在成员正忙着的时候，临时插一句话给他。
 *
 * 三种时机（前端如实显示后端回报的那一种，不美化）：
 *   · steer    —— 立刻：DSH 成员走引擎 steer（插进当前回合的下一个步骤边界），
 *                 CLI 成员走收件箱（他每个工具步读一次 inbox）；
 *   · restart  —— 立刻并打断：杀掉当前这一轮，用「原任务 + 这句话」重跑；
 *   · queue    —— 下一轮：写进收件箱，编排器在下一轮组装提示词时带上。
 *
 * 这个文件只放**纯逻辑**（提示词拼装）；RPC 的落地在 rpc/steer.ts。
 */

/**
 * 打断重定向时，把用户插话放在**原任务前面**。
 *
 * 为什么前置而不是追加：重跑的这一轮，成员读到的第一段就是这个新要求 ——
 * 模型按"最近的指令优先"理解，前置才真的压得住原来的方向。
 * 原任务原样保留在后面（"其余部分继续做"），避免把已完成的部分丢掉重来。
 */
export function redirectPrompt(prompt: string, text: string): string {
  const body = String(text ?? '').trim()
  if (!body) return prompt
  return (
    `【用户插话（打断重定向）：下面这条优先于原任务，原任务的其余部分继续做】\n` +
    `· ${body}\n\n${prompt}`
  )
}

/** 排队的插话在下一轮提示词里长什么样（编排器组装提示词时用）。 */
export function queuedSteerBlock(lines: string[]): string {
  const body = lines.filter(Boolean).join('\n')
  if (!body) return ''
  return `【用户插话（排队，等你这轮开始时处理）】\n${body}\n\n`
}
