/**
 * 成员能力预设验收（2026-11-27）
 *
 * 成员级声明：工具白名单 + 沙箱档，存在 `settings.memberPreset.<id>`。
 * 安全原则：预设只能收紧 —— 沙箱取更严、工具取交集；坏 JSON 当没有。
 *
 * 用法：node backend-ts/verify-member-preset.mjs
 */
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const { parseMemberPreset, readMemberPreset, stricterMode, intersectTools } = await import(
  './capability/memberPreset.ts'
)

const parsed = parseMemberPreset('{"sandbox":"read-only","tools":["read","grep","read",""]}')
check('解析合法预设', parsed?.sandbox === 'read-only' && parsed?.tools?.join(',') === 'read,grep', JSON.stringify(parsed))
check('未知 sandbox 忽略', parseMemberPreset('{"sandbox":"yolo","tools":["read"]}')?.sandbox === undefined)
check('坏 JSON → null', parseMemberPreset('{oops') === null)
check('空对象 → null', parseMemberPreset('{}') === null && parseMemberPreset('') === null)
check('工具去重/去空/截断', parseMemberPreset({ tools: ['a', 'a', '', 'b'] })?.tools?.join(',') === 'a,b')

check('沙箱收紧：角色 danger + 预设 read-only → read-only', stricterMode('danger-full-access', 'read-only') === 'read-only')
check('沙箱不放大：角色 read-only + 预设 danger → read-only', stricterMode('read-only', 'danger-full-access') === 'read-only')
check('沙箱：同档不变', stricterMode('workspace-write', 'workspace-write') === 'workspace-write')
check('沙箱：预设缺省 → 角色值', stricterMode('workspace-write', undefined) === 'workspace-write')

check('工具交集：只保留两边都有', intersectTools(['read', 'write', 'grep'], ['read', 'grep', 'bash'])?.join(',') === 'read,grep')
check('工具：角色无白名单 → 用预设', intersectTools(undefined, ['read'])?.join(',') === 'read')
check('工具：预设为空 → 角色不变', intersectTools(['read'], [])?.join(',') === 'read')
check('工具：完全不相交 → 空', intersectTools(['read'], ['bash'])?.length === 0)

// settings 读取（假 db）
const store = new Map([['memberPreset.a1', '{"sandbox":"read-only","tools":["read"]}']])
const db = {
  prepare: () => ({ get: (key) => (store.has(key) ? { value: store.get(key) } : undefined) }),
}
check('从 settings 读预设', readMemberPreset(db, 'a1')?.sandbox === 'read-only')
check('没配置 → null', readMemberPreset(db, 'nope') === null)
check('坏 db → null（不抛）', readMemberPreset(null, 'a1') === null && readMemberPreset({ prepare: () => { throw new Error('x') } }, 'a1') === null)

console.log(`\n${failures === 0 ? '成员能力预设验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
