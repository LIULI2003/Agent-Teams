/**
 * 角色级工具白名单（2026-11-24）。
 *
 * 执行成员：文件读写 + shell + 回报，不给 board_publish/delegate/ask。
 *
 * 负责人的白名单（LEADER_TOOLS）已删：全仓库 0 引用，且表里混进了
 * delegate / delegate_result 这种 UI 步骤名（不是工具）。负责人现在走
 * 全量工具 + 审批闸门，不再靠白名单“摘工具”。
 *
 * 目的：减少每轮 tool schema 与误用，不改变任务语义。
 *
 * 规划轮（2026-11-24 起）不再在这里配白名单：
 * DSH plan mode 抄的是“工具全部保留、靠 sandbox + 审批兜底”，
 * 以前那个 `PLAN_TOOLS = []`（0 工具、1 次请求）已经删掉。
 * 规划轮的约束在 `core/planPolicy.ts` 的 DSH_PLAN_MODE_POLICY（system prompt section）。
 */

export const MEMBER_TOOLS = [
  'read',
  'write',
  'edit',
  'apply_patch',
  'str_replace_editor',
  'glob',
  'grep',
  'pwsh',
  // ★ 2026-11-26：后台命令的三件套。
  //   pwsh 本身支持 run_in_background / timeoutMs（DSH 原生），但不给 job_output
  //   就等于"只能起、不能收"—— 成员看不到构建日志，只能同步死等。
  //   这三个工具都是只读/终止自己起的 job，不扩大写权限。
  'job_output',
  'job_list',
  'job_kill',
  'todo_write',
  'present',
  'web_fetch',
  // 前端成员直接读取 Uiverse 真实组件，避免靠记忆重画近似控件。
  'uiverse_search',
  'uiverse_get',
  // DawnUI：成体系的社区控件库（非商用许可，商用交付需先取得作者许可）。
  'dawnui_search',
  'dawnui_get',
  'board_list',
  'board_update',
  'mail_send',
  'mail_read',
  'task_progress',
  'task_complete',
]
