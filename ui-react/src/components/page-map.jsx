/** 功能地图：页面卡支持编辑名称 / 路由 / 用途，并显示来源与置信度。 */
const SOURCE_LABEL = { contract: "契约", repo: "仓库", inferred: "推断" };

function sourceClassOf(source) {
  return { contract: "is-contract", repo: "is-repo", inferred: "is-inferred" }[source] || "is-missing";
}

function pageFileText(page) {
  return (page.files || []).join(", ");
}

export function PageMap({ brief, onChangePage, disabled = false }) {
  const pages = brief?.pages || [];
  const patch = (index, value) => {
    const current = pages[index];
    const touched = ["name", "route", "purpose"].some((key) => key in value);
    const next = {
      ...current,
      ...value,
      ...(touched
        ? {
            source: "inferred",
            confidence: Math.min(Number(current?.confidence) || 0.5, 0.5),
            evidence: [...(current?.evidence || []), "用户手动修改，降级为推断"],
          }
        : {}),
    };
    onChangePage?.(index, next);
  };
  return (
    <section className="design-page-map" aria-label="功能地图">
      <header className="design-page-map-head">
        <div>
          <b>功能地图</b>
          <span>{pages.length} 个页面 · 按功能生成</span>
        </div>
      </header>
      <div className="design-page-map-list">
        {pages.map((page, index) => {
          const source = SOURCE_LABEL[page.source] || "缺来源";
          const sourceClass = { contract: "is-contract", repo: "is-repo", inferred: "is-inferred" }[page.source] || "is-missing";
          const confidence = Number.isFinite(Number(page.confidence))
            ? `${Math.round(Number(page.confidence) * 100)}%`
            : "缺置信度";
          return (
            <fieldset className={"design-page-card " + sourceClass} key={page.id || index}>
              <legend>
                <span>{String(index + 1).padStart(2, "0")}</span>
                <em className={"design-page-source " + sourceClassOf(page.source)}>{source}</em>
                <small>{confidence}</small>
              </legend>
              <label>
                <span>页面名称</span>
                <input
                  aria-label={`页面 ${index + 1} 名称`}
                  value={page.name}
                  disabled={disabled}
                  onChange={(event) => patch(index, { name: event.target.value })}
                />
              </label>
              <label>
                <span>路由</span>
                <input
                  aria-label={`页面 ${index + 1} 路由`}
                  value={page.route}
                  disabled={disabled}
                  onChange={(event) => patch(index, { route: event.target.value })}
                />
              </label>
              <label>
                <span>页面用途</span>
                <input
                  aria-label={`页面 ${index + 1} 用途`}
                  value={page.purpose}
                  disabled={disabled}
                  onChange={(event) => patch(index, { purpose: event.target.value })}
                />
              </label>
              <label>
                <span>交付文件</span>
                <input
                  aria-label={`页面 ${index + 1} 交付文件`}
                  value={pageFileText(page)}
                  disabled={disabled}
                  onChange={(event) =>
                    patch(index, {
                      files: [...new Set(event.target.value.split(/[,\n]/).map((file) => file.trim()).filter(Boolean))],
                    })
                  }
                />
              </label>
              {(page.fields || []).length ? (
                <div className="design-page-fields" aria-label={`${page.name} 字段`}>
                  {page.fields.slice(0, 8).map((field) => (
                    <span className={"design-field-chip " + sourceClassOf(field.source)} title={`${field.type} · ${field.source || "缺来源"}`} key={field.name}>
                      {field.name}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="design-page-empty-field">没有契约字段：按线框交付，不编造接口字段。</p>
              )}
            </fieldset>
          );
        })}
        {pages.length === 0 ? (
          <div className="design-page-map-empty">
            <b>还没有页面</b>
            <span>模型没有返回页面时不会用模板凑数；请重试生成或检查任务计划。</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
