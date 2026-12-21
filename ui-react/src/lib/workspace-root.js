/**
 * 资源管理器根目录。
 *
 * 工作区会话必须直接跟随该会话绑定的 workspace_path；
 * 不能等 thread.workDir（异步快照会滞后，旧响应还会覆盖新目录）。
 * AI / 群聊没有自己的工作区时，才回退到最近的工作区。
 */
export function workspaceFileRoot(currentGroup, firstWorkspacePath = '', threadWorkDir = '') {
  if (String(currentGroup?.kind || '') === 'work') {
    return String(currentGroup?.ws || '').trim();
  }
  return String(firstWorkspacePath || threadWorkDir || '').trim();
}
