/**
 * 各 CLI 预设的非交互参数（适配器共享的唯一实现）
 *
 * 2026-12-06 R4：从 `memberCli.ts` 抽出来，旧参数入口和 agent adapter 注册表
 * 共用这一份 —— 参数只有一处，快照测试钉住"给定权限/模型，argv 不变"。
 *
 * 输入只依赖：preset、用户额外参数、是否用成员模型、权限、模型 ID。
 */
export type AgentPermission = 'read-only' | 'workspace-write' | 'danger-full-access'
export type AgentPreset = 'codex' | 'claude' | 'dsh' | 'qwen' | 'kimi' | 'gemini' | 'minimax' | 'crush' | 'custom'

export interface PresetArgvConfig {
  preset: AgentPreset
  args: string[]
  useMemberModel: boolean
}

function modelArgs(cfg: PresetArgvConfig, model: string, compatible: RegExp): string[] {
  return cfg.useMemberModel && model && compatible.test(String(model)) ? ['--model', String(model)] : []
}

/** 按预设生成非交互 argv；额外参数由用户在成员设置里逐行配置，位置保持不变。 */
export function presetArgv(
  cfg: PresetArgvConfig,
  permission: AgentPermission,
  model = '',
): string[] {
  const extra = [...cfg.args]
  if (cfg.preset === 'codex') {
    const sandbox = permission === 'read-only'
      ? 'read-only'
      : permission === 'danger-full-access'
        ? 'danger-full-access'
        : 'workspace-write'
    return [
      'exec',
      '--json',
      '--skip-git-repo-check',
      // Codex 0.174 起 `exec` 不再接受 `--ask-for-approval`（非交互模式本身不弹审批），
      // 权限只由 --sandbox 控制；保留旧旗标会让整条命令 "unexpected argument" 直接失败。
      '--sandbox',
      sandbox,
      ...(cfg.useMemberModel && model ? ['--model', model] : []),
      ...extra,
      '-',
    ]
  }
  if (cfg.preset === 'claude') {
    const mode = permission === 'read-only'
      ? 'plan'
      : permission === 'danger-full-access'
        ? 'bypassPermissions'
        : 'acceptEdits'
    return [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--permission-mode',
      mode,
      ...(mode === 'bypassPermissions' ? ['--allow-dangerously-skip-permissions'] : []),
      ...modelArgs(cfg, model, /claude|sonnet|opus|haiku/i),
      ...extra,
    ]
  }
  if (cfg.preset === 'dsh') {
    return [
      '--profile',
      'headless',
      '--permission-mode',
      permission,
      '--approval-policy',
      'never',
      ...extra,
      '-',
    ]
  }
  if (cfg.preset === 'qwen') {
    const mode = permission === 'read-only'
      ? 'plan'
      : permission === 'danger-full-access'
        ? 'yolo'
        : 'auto-edit'
    return [
      '--prompt',
      '-',
      '--output-format',
      'stream-json',
      '--approval-mode',
      mode,
      ...modelArgs(cfg, model, /qwen/i),
      ...extra,
    ]
  }
  if (cfg.preset === 'gemini') {
    const mode = permission === 'read-only'
      ? 'plan'
      : permission === 'danger-full-access'
        ? 'yolo'
        : 'auto_edit'
    return [
      '-p',
      '-',
      '--output-format',
      'stream-json',
      '--approval-mode',
      mode,
      ...modelArgs(cfg, model, /gemini/i),
      ...extra,
    ]
  }
  if (cfg.preset === 'kimi') {
    // Kimi Code 的 prompt 走 `-p`（由 runMemberCliTurn 以临时任务文件注入），
    // 这里只放输出格式；不要加 stdin 约定（它不读 stdin）。
    return ['--output-format', 'stream-json', ...extra]
  }
  if (cfg.preset === 'crush') {
    // Crush 的 `run` 会把 stdin 读完后执行；`-y` 跳过交互确认（-yy 连危险命令也放行），
    // `--quiet` 去掉 spinner。GLM-5.3-Flash 始终思考，必须显式给 reasoning effort。
    const yolo = permission === 'danger-full-access' ? '-yy' : '-y'
    return ['run', '--quiet', yolo, '--reasoning-effort', 'low', ...extra]
  }
  if (cfg.preset === 'minimax') {
    // MiniMax Code（mcode）headless：只有 --input - 才读 stdin（显式约定）。
    // 权限只有 smart/full/off：off=只读；smart=自动分类（高危会失败而不是等人）；
    // full=跳过常规权限确认。模型必须是 provider/model 形式，裸模型 ID 不传。
    const policy = permission === 'read-only'
      ? 'off'
      : permission === 'danger-full-access'
        ? 'full'
        : 'smart'
    return [
      'exec',
      '--input',
      '-',
      '--output-format',
      'stream-json',
      '--prompt-mode',
      'coding',
      '--permission',
      policy,
      ...(cfg.useMemberModel && /[\\/]/.test(model) ? ['--model', String(model)] : []),
      ...extra,
    ]
  }
  return [
    ...extra,
    ...(cfg.useMemberModel && model ? ['--model', model] : []),
  ]
}
