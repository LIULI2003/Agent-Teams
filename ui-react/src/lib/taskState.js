/**
 * 任务状态 → 界面文案（2026-11-27，配合 `work_run_items.state`）
 *
 * 以前运行面板只有「完成 / 待执行」两档：产物交付了但验收没过、等待批准、返工中
 * 都显示成"待执行"，用户看不出这一轮卡在哪。状态机（core/taskState.ts）已经落库，
 * 这里只负责把状态翻译成人话；老数据没有 state 时退回 done 两档。
 */

const TASK_STATE_LABEL = {
  draft: "草稿",
  ready: "待执行",
  claimed: "已认领",
  running: "进行中",
  waiting_approval: "待批准",
  in_review: "待复核",
  changes_requested: "返工中",
  done: "完成",
  blocked: "阻塞",
  failed: "重试耗尽",
  cancelled: "已取消",
};

export function taskStateLabel(task) {
  const state = String(task?.state ?? "").trim();
  if (state && TASK_STATE_LABEL[state]) return TASK_STATE_LABEL[state];
  return task?.done ? "完成" : "待执行";
}
