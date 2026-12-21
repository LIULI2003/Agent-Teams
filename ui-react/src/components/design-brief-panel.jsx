/** 设计简报：只读摘要 + 少量可编辑约束（目标 / 类型 / UI 库 / 响应式）。 */
import { DESIGN_CHANGE_TYPES, DESIGN_DEVICES } from "../lib/uiDesignState.js";

function SourceStat({ source, count }) {
  const labels = { contract: "契约", repo: "仓库", inferred: "推断" };
  const sourceClass = { contract: "is-contract", repo: "is-repo", inferred: "is-inferred" }[source] || "";
  return (
    <span className={"design-source-stat " + sourceClass}>
      {labels[source] || source}<b>{count}</b>
    </span>
  );
}

export function DesignBriefPanel({
  brief,
  engine,
  scan,
  patchBrief,
  libraryOptions = [],
  loading = false,
  onManageLibraries,
}) {
  const counts = { contract: 0, repo: 0, inferred: 0 };
  for (const page of brief?.pages || []) {
    if (counts[page.source] !== undefined) counts[page.source] += 1;
  }
  const isFallback = (engine?.provider || brief?.engine?.provider) !== "model";
  return (
    <section className="design-brief-panel" aria-label="设计简报">
      <header className="design-brief-panel-head">
        <div>
          <small>01 简报</small>
          <b>{brief?.projectName || "当前项目"}</b>
          <span>{brief?.technologyStack || "沿用项目现有技术栈"}</span>
        </div>
        <span className={`design-engine-badge${isFallback ? " is-fallback" : " is-model"}`}>
          {isFallback ? "草稿推断" : "模型生成"}
        </span>
      </header>

      {isFallback ? (
        <p className="design-engine-note" role="note">
          {brief?.engine?.reason || engine?.reason || "模型未返回可用简报，页面按功能流生成线框；字段需人工确认后才能提交。"}
        </p>
      ) : null}

      <div className="design-brief-summary">
        <label className="design-goal-field">
          <span>本次要设计的页面和目标</span>
          <input
            aria-label="设计目标"
            value={brief?.goal || ""}
            disabled={loading}
            onChange={(event) => patchBrief({ goal: event.target.value })}
            placeholder="例如：做一个商城系统，覆盖登录、商品、购物车、结算和订单"
          />
        </label>
        <div className="design-brief-types" role="group" aria-label="设计类型">
          {DESIGN_CHANGE_TYPES.map((type) => (
            <button
              type="button"
              key={type.id}
              className={brief?.changeType === type.id ? "on" : ""}
              aria-pressed={brief?.changeType === type.id}
              title={type.description}
              onClick={() => patchBrief({ changeType: type.id })}
            >
              {type.label}
            </button>
          ))}
        </div>
      </div>

      <div className="design-brief-fields">
        <label className="design-library-field">
          <b>UI 库约束</b>
          <select
            aria-label="UI 库约束"
            value={brief?.uiLibraryId || ""}
            onChange={(event) => patchBrief({ uiLibraryId: event.target.value })}
          >
            <option value="">跟随可用库</option>
            {libraryOptions.map((library) => (
              <option value={library.id} key={library.id}>
                {library.name} · {library.packageName}
              </option>
            ))}
          </select>
        </label>
        <label className="design-library-field">
          <b>新依赖</b>
          <select
            aria-label="新依赖策略"
            value={brief?.dependencyPolicy || "allow"}
            onChange={(event) => patchBrief({ dependencyPolicy: event.target.value })}
          >
            <option value="allow">允许并明确展示</option>
            <option value="reuse">只复用已安装依赖</option>
            <option value="none">禁止新增 UI 依赖</option>
          </select>
        </label>
        <div className="design-brief-devices">
          <b>响应式范围</b>
          <div className="design-device-options">
            {DESIGN_DEVICES.map((device) => {
              const active = (brief?.responsive || []).includes(device.id);
              return (
                <button
                  type="button"
                  key={device.id}
                  className={active ? "on" : ""}
                  aria-pressed={active}
                  onClick={() => {
                    const current = brief?.responsive || [];
                    patchBrief({
                      responsive: active ? current.filter((id) => id !== device.id) : [...current, device.id],
                    });
                  }}
                >
                  {active ? "✓ " : ""}{device.label}
                </button>
              );
            })}
          </div>
        </div>
        <button type="button" className="design-manage-link" onClick={onManageLibraries}>
          管理 UI 库
        </button>
      </div>

      <div className="design-brief-evidence">
        <div className="design-source-stats" aria-label="页面来源统计">
          <SourceStat source="contract" count={counts.contract} />
          <SourceStat source="repo" count={counts.repo} />
          <SourceStat source="inferred" count={counts.inferred} />
          <span className="design-scan-meta">
            {scan
              ? `扫描：${scan.pageCount} 个页面文件 · ${scan.operationCount} 个接口 · ${scan.entityCount} 个实体`
              : loading
                ? "正在扫描仓库与契约…"
                : "未取得仓库证据"}
          </span>
        </div>
        <details className="design-evidence-details">
          <summary>依据</summary>
          <ul>
            {(brief?.evidence || []).slice(0, 8).map((item) => <li key={item}>{item}</li>)}
            {(brief?.evidence || []).length === 0 ? <li>没有仓库证据，当前页面均为推断</li> : null}
          </ul>
        </details>
      </div>
    </section>
  );
}
