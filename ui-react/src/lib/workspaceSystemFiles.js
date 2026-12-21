/**
 * Agent Teams 自动维护的工作区支撑文件。
 *
 * 这些文件在磁盘上仍有用途（团队规则、Maven/npm 缓存重定向），
 * 但不应混在用户的业务源码里展示。
 */
const INTERNAL_NAMES = new Set([
  ".agentctx",
  ".agentteams",
  ".cache",
  ".mvn",
  ".npm-cache",
  ".pnpm-store",
  ".read-manifest",
  ".npmrc",
  "AGENTS.md",
])

export function isInternalWorkspaceEntry(entry) {
  const name = typeof entry === "string" ? entry : entry?.name
  return INTERNAL_NAMES.has(String(name || "").trim())
}

export function isInternalWorkspacePath(path) {
  return String(path || "")
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((part) => INTERNAL_NAMES.has(part))
}
