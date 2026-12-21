/** 04 交付确认：页面/路由/组件/令牌/断点/修改文件/验收命令一次性提交。 */
export function DeliveryPanel({
  open = false,
  applying = false,
  busy = false,
  error = "",
  errorKind = "spec",
  readiness,
  delivery,
  designSource,
  revision = 1,
  onClose,
  onApply,
  onFixIssue,
}) {
  if (!open) return null;
  return (
    <div className="ud-delivery-backdrop" role="presentation">
      <section className="ud-delivery" role="dialog" aria-modal="true" aria-labelledby="ud-delivery-title">
        <header>
          <div><span>04 交付确认</span><h3 id="ud-delivery-title">应用前核对设计规格</h3></div>
          <button type="button" onClick={onClose} disabled={applying}>关闭</button>
        </header>
        <div className="ud-delivery-body">
          <section className="wide ud-delivery-readiness">
            <b>交付前统一检查</b>
            <div className="ud-delivery-checklist">
              {(readiness?.checklist || []).map((item) => (
                <span className={item.ok ? "ok" : "missing"} key={item.id}>
                  {item.ok ? "✓" : "!"} {item.label}
                </span>
              ))}
            </div>
          </section>
          <section>
            <b>页面清单与路由</b>
            {(delivery?.pages || []).map((page) => (
              <span className="ud-delivery-page" key={page.id}>
                <strong>{page.name}</strong>
                <code>{page.route}</code>
                <small>{page.files?.join(" · ") || "缺少交付文件"}</small>
                <small className="ud-delivery-page-source">
                  来源 {page.source || "缺失"}{Number.isFinite(Number(page.confidence)) ? ` · ${Math.round(Number(page.confidence) * 100)}%` : ""}
                  {page.fields?.length ? ` · 字段 ${page.fields.map((field) => field.name).join(" / ")}` : " · 线框字段"}
                </small>
              </span>
            ))}
          </section>
          <section>
            <b>组件清单</b>
            <div>{(delivery?.components || []).map((component) => <span key={component}>{component}</span>)}</div>
          </section>
          <section>
            <b>设计令牌</b>
            <div className="ud-delivery-tokens">
              {Object.entries(delivery?.tokens || {}).map(([key, value]) => (
                <span key={key}><i style={String(value).startsWith("#") ? { background: value } : undefined} />{key}<code>{String(value)}</code></span>
              ))}
            </div>
          </section>
          <section>
            <b>响应式断点</b>
            {(delivery?.responsive || []).map((item) => <span key={item.id}>{item.label}<code>{item.rule}</code></span>)}
          </section>
          <section>
            <b>技术文件与依赖</b>
            {delivery?.files?.length
              ? delivery.files.map((file) => <code key={file}>{file}</code>)
              : <span>由前端任务在执行时补全具体文件</span>}
            {(delivery?.dependencies || []).map((dependency) => <span key={dependency}>{dependency}<em>依赖</em></span>)}
            {!delivery?.introducesNewDependencies ? <span>不引入新依赖<em className="ok">已确认</em></span> : null}
          </section>
          <section className="wide">
            <b>验收标准与构建命令</b>
            {(delivery?.acceptance || []).map((item) => <span key={item}>✓ {item}</span>)}
            <code>{delivery?.verifyCommand}</code>
          </section>
          {designSource ? (
            <section className="wide">
              <b>UIUXProMax 数据来源</b>
              <span>{designSource.sourceLabel || "UIUXProMax 官方快照"}<code>{designSource.version}</code></span>
              <span>许可证<code>{designSource.license}</code></span>
              <span>拉取时间<code>{designSource.fetchedAt}</code></span>
              <code>{designSource.repositoryCommitUrl || designSource.repository}</code>
            </section>
          ) : null}
        </div>
        {readiness?.issues?.length ? (
          <div className="ud-delivery-issues" role="alert">
            <b>交付规格还有 {readiness.issues.length} 项需要修正</b>
            <span>{readiness.issues.slice(0, 3).map((issue) => issue.message).join("；")}</span>
            <div>
              {readiness.issues.some((issue) => issue.kind === "draft") ? (
                <button type="button" onClick={() => onFixIssue?.("draft")}>返回修正草稿</button>
              ) : null}
              {readiness.issues.some((issue) => issue.kind === "spec") ? (
                <button type="button" onClick={() => onFixIssue?.("spec")}>检查执行规格</button>
              ) : null}
            </div>
          </div>
        ) : null}
        {error ? (
          <div className={"ud-delivery-error kind-" + (errorKind || "spec")} role="alert">
            <b>
              {errorKind === "draft"
                ? "草稿问题"
                : errorKind === "task"
                  ? "任务恢复失败"
                  : "规格问题"}
              ，草稿已保留
            </b>
            <span>{error}</span>
            <div>
              {errorKind === "draft" ? (
                <button type="button" onClick={() => onFixIssue?.("draft")}>返回修正草稿</button>
              ) : null}
              {errorKind === "spec" ? (
                <button type="button" onClick={() => onFixIssue?.("spec")}>检查执行规格</button>
              ) : null}
              {errorKind === "task" ? (
                <button type="button" onClick={onApply} disabled={applying || busy}>重试恢复任务</button>
              ) : null}
            </div>
          </div>
        ) : null}
        <footer>
          <span>{applying ? "正在保存规格并恢复前端任务…" : `Revision ${revision} · ${delivery?.pages?.length || 0} 页 · ${delivery?.components?.length || 0} 个组件`}</span>
          <button type="button" onClick={onClose} disabled={applying}>继续编辑</button>
          <button type="button" className="primary" onClick={onApply} disabled={applying || busy || !readiness?.ok}>
            {applying ? "应用中…" : error ? "重试应用并搭建" : "应用并搭建"}
          </button>
        </footer>
      </section>
    </div>
  );
}
