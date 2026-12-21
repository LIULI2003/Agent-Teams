import type { DatabaseSync } from 'node:sqlite'

/**
 * 把没有会话归属的历史消息归到指定会话。
 *
 * 新工作区的第一条用户消息可能先于 conv_sessions 初始化写入，
 * 留下 session_id/ws 为空；读取端按当前会话过滤时就会把这句话藏掉。
 * 这里按 gid 一次性补齐，后续轮询是空操作。
 */
export function scopeOrphanedMessages(
  conn: DatabaseSync,
  gid: string,
  sessionId: string,
  ws = '',
): number {
  if (!conn || !gid || !sessionId) return 0
  try {
    const result = conn
      .prepare(
        `UPDATE messages
            SET session_id = CASE
                  WHEN COALESCE(session_id,'')='' THEN ?1
                  ELSE session_id
                END,
                ws = CASE
                  WHEN COALESCE(ws,'')='' AND ?2<>'' THEN ?2
                  ELSE ws
                END
          WHERE group_id=?3
            AND (
              COALESCE(session_id,'')=''
              OR (COALESCE(ws,'')='' AND ?2<>'')
            )`,
      )
      .run(sessionId, String(ws ?? ''), gid)
    return Number((result as { changes?: number }).changes ?? 0)
  } catch {
    return 0
  }
}
