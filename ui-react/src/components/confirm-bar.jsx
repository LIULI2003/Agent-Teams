/** 底部确认栏：唯一主按钮 + 已选摘要；未选择时把下一步写清楚。 */
export function ConfirmBar({
  brief,
  selectedDirection,
  engine,
  valid = false,
  issues = [],
  busy = false,
  submitting = false,
  keepExisting = false,
  onConfirm,
  onOpenStudio,
  onKeepExistingRequest,
}) {
  const hasSelection = Boolean(selectedDirection);
  const isFallback = selectedDirection?.source !== "model"
    || (engine?.provider || brief?.engine?.provider || "fallback") !== "model";
  const fileCount = new Set((brief?.pages || []).flatMap((page) => page.files || [])).size;
  const disabled = busy || submitting || !valid || (!hasSelection && !keepExisting);
  return (
    <div className="design-confirm-bar" role="region" aria-label="确认设计方向">
      <div className="design-confirm-summary" aria-live="polite">
        {keepExisting ? (
          <>
            <span>沿用现有视觉 · 已选择</span>
            <b>不引入新的 UI 套件，按现有组件完成前端任务</b>
          </>
        ) : hasSelection ? (
          <>
            <span>
              {selectedDirection.name} · 已选择
              {isFallback ? <em className="design-confirm-fallback">草稿推断</em> : null}
            </span>
            <b>
              {brief?.pages?.length || 0} 页 · {selectedDirection.density} 密度 · {selectedDirection.font} · {selectedDirection.radius} 圆角
            </b>
            <small>{(brief?.pages || []).map((page) => page.route).join(" · ")} · 预计 {fileCount} 个文件</small>
          </>
        ) : (
          <>
            <span className="design-confirm-hint">点一张方向卡即可继续</span>
            <b>推荐方向只表示首选，必须点击后才算「已选择」</b>
            <small>选择后才能确认方案，或主动进入画布微调</small>
          </>
        )}
      </div>

      <div className="design-confirm-note">
        {!valid
          ? issues[0] || "请补全方案信息"
          : submitting
            ? "正在提交完整方案…"
            : isFallback
              ? "当前是草稿推断：提交前请核对页面来源与字段"
              : "模型已按任务计划、仓库扫描和接口契约生成简报"}
      </div>

      <div className="design-confirm-actions">
        <button type="button" className="design-keep-existing-link" onClick={onKeepExistingRequest}>
          {keepExisting ? "✓ 沿用现有视觉" : "沿用现有视觉"}
        </button>
        <button
          type="button"
          className="design-studio-entry"
          onClick={onOpenStudio}
          disabled={busy || submitting || !valid || !hasSelection}
        >
          进入画布微调
        </button>
        <button
          type="button"
          className="plan-takeover-primary"
          onClick={onConfirm}
          disabled={disabled}
        >
          {busy || submitting ? "正在提交…" : "确认方案并继续"}
        </button>
      </div>
    </div>
  );
}
