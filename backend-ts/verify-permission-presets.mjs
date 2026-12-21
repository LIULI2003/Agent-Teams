/**
 * 权限档（DSH interaction-permission-presets 的产品版）验收（2026-11-27）
 *
 * 钉住：
 *   1. 四个档位映射到正确的 sandbox + approval；
 *   2. groupPerm RPC 收到 preset 时**一次写两个设置**，并用当前值反推 preset 返回给前端；
 *   3. 单改某个旋钮后能正确反推（对不上任何档位 = custom）。
 *
 * 用法：node backend-ts/verify-permission-presets.mjs
 */
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const { PERMISSION_PRESETS, permissionPresetOf, presetFor } = await import('./capability/permissionPresets.ts')
const { createTeamRpc } = await import('./rpc/team.ts')

check('四个档位齐全', PERMISSION_PRESETS.map((p) => p.key).join(',') === 'readonly,standard,full,yolo', PERMISSION_PRESETS.map((p) => p.key).join(','))
check('readonly 档映射', permissionPresetOf('readonly')?.sandbox === 'read-only' && permissionPresetOf('readonly')?.approval === 'ask')
check('yolo 档映射', permissionPresetOf('yolo')?.sandbox === 'danger-full-access' && permissionPresetOf('yolo')?.approval === 'never')
check('full 档映射', permissionPresetOf('full')?.sandbox === 'danger-full-access' && permissionPresetOf('full')?.approval === 'allow')
check('未知档返回 null', permissionPresetOf('nope') === null && permissionPresetOf('') === null)
check('反推：标准档', presetFor('workspace-write', 'ask') === 'standard')
check('反推：对不上 = custom', presetFor('workspace-write', 'never') === 'custom', presetFor('workspace-write', 'never'))

// groupPerm：stub 掉数据库，只钉"一次写两个设置 + 返回 preset"
const settings = new Map()
const deps = {
  currentGroupId: () => 'g1',
  setSetting: (key, value) => settings.set(key, value),
  resolvedPerm: (gid) => settings.get(`perm.${gid}`) || 'workspace-write',
  resolvedApproval: (gid) => settings.get(`approval.${gid}`) || 'ask',
  defaultPerm: 'workspace-write',
}
const handlers = createTeamRpc(deps)

const readonly = await handlers.groupPerm({ preset: 'readonly' })
check('preset=readonly 写 perm', settings.get('perm.g1') === 'read-only', JSON.stringify([...settings]))
check('preset=readonly 写 approval', settings.get('approval.g1') === 'ask')
check('响应带 mode/approval/preset', readonly.mode === 'read-only' && readonly.approval === 'ask' && readonly.preset === 'readonly', JSON.stringify(readonly))

const yolo = await handlers.groupPerm({ preset: 'yolo' })
check('preset=yolo 写入完全权限', settings.get('perm.g1') === 'danger-full-access')
check('preset=yolo 写入 never', settings.get('approval.g1') === 'never')
check('yolo 响应反推正确', yolo.preset === 'yolo', JSON.stringify(yolo))

await handlers.groupPerm({ approval: 'ask' })
check('完全权限下显式 ask 反推为 custom', (await handlers.groupPerm({})).preset === 'custom', JSON.stringify(await handlers.groupPerm({})))

await handlers.groupPerm({ mode: 'workspace-write' })
const custom = await handlers.groupPerm({})
check('自定义组合反推为 custom', (await handlers.groupPerm({ approval: 'never' })).preset === 'custom', JSON.stringify(custom))

console.log(`\n${failures === 0 ? '权限档验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
