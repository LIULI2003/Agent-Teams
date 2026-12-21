/** 三套方向：同一页面的迷你 AppShell，各自 token / 字体 / 圆角 / 密度。 */
import { DesignPreview } from "./design-preview.jsx";
import { directionPreviewDesign, normalizeBriefPayload } from "../lib/uiDesignApi.js";

function TokenSwatches({ tokens = {} }) {
  return (
    <span className="design-token-swatches" aria-hidden="true">
      {["background", "surface", "text", "accent", "border"].map((key) => (
        <i key={key} style={{ background: tokens[key] }} title={`${key}: ${tokens[key] || ""}`} />
      ))}
    </span>
  );
}

export function DirectionGrid({
  brief,
  directions = [],
  selectedId = "",
  onSelect,
  onReroll,
  onOpenKit,
  loading = false,
  disabled = false,
  engine,
}) {
  const normalizedBrief = normalizeBriefPayload(brief);
  const isFallback = directions.some((direction) => direction.source !== "model")
    || (engine?.provider || "fallback") !== "model";
  const chooseAt = (index) => {
    if (!directions.length || disabled) return;
    const next = directions[(index + directions.length) % directions.length];
    if (next) onSelect?.(next.id);
  };
  return (
    <section className="design-direction-grid-wrap" aria-label="设计方向">
      <header className="design-direction-grid-head">
        <div>
          <b>02 方向</b>
          <span>
            {loading ? "正在生成三套同页方向…" : `同一页面 · ${directions.length} 套方向 · ${isFallback ? "草稿推断" : "模型生成"}`}
          </span>
        </div>
        <div className="design-direction-grid-actions">
          <button type="button" onClick={onOpenKit} disabled={disabled}>
            组件抽屉
          </button>
          <button type="button" onClick={onReroll} disabled={disabled || loading}>
            换视觉方向
          </button>
        </div>
      </header>

      <div
        className="design-direction-grid"
        role="listbox"
        aria-label="设计方案"
        onKeyDown={(event) => {
          const activeIndex = directions.findIndex((direction) => direction.id === selectedId);
          if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            chooseAt(activeIndex < 0 ? directions.length - 1 : activeIndex - 1);
          } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            chooseAt(activeIndex < 0 ? 0 : activeIndex + 1);
          }
        }}
      >
        {directions.map((direction, index) => {
          const active = direction.id === selectedId;
          const page = (brief?.pages || []).find((item) => item.id === direction.pageId)
            || (brief?.pages || [])[0];
          return (
            <button
              type="button"
              role="option"
              id={`design-option-${direction.id}`}
              aria-selected={active}
              aria-pressed={active}
              aria-label={`${direction.name}${direction.recommended ? "，推荐" : ""}`}
              data-design-id={direction.id}
              data-recommended={direction.recommended ? "true" : "false"}
              className={"design-option" + (active ? " is-active" : "") + (direction.recommended ? " is-recommended" : "")}
              onClick={() => {
                if (!disabled) onSelect?.(direction.id);
              }}
              key={direction.id}
            >
              <span className="design-option-index">{String(index + 1).padStart(2, "0")}</span>
              <span className="design-option-badges">
                {direction.recommended ? <em className="design-option-recommended">推荐</em> : null}
                {active ? <em className="design-option-check">✓ 已选择</em> : null}
              </span>
              <span className="design-option-preview" aria-label={`${direction.name} 真实预览`}>
                <DesignPreview
                  design={directionPreviewDesign(direction, normalizedBrief)}
                  compact
                  pageTitle={page?.name}
                  pageId={page?.id}
                  layout={page?.layout || direction.layout}
                />
              </span>
              <span className="design-option-copy">
                <span className="design-option-title"><b>{direction.name}</b><em>{direction.density}</em></span>
                <span className="design-option-description">{direction.subtitle || direction.description}</span>
              </span>
              <span className="design-option-tokens">
                <TokenSwatches tokens={direction.tokens} />
                <span>{direction.font}</span>
                <span>{direction.radius} 圆角</span>
              </span>
              <span className="design-option-pages">
                <span>
                  <i>{page?.name || "页面"}</i>
                  <small>{page?.route || "/"}</small>
                </span>
                {(page?.components || []).slice(0, 3).map((component) => (
                  <span className="design-option-component" key={component}>{component}</span>
                ))}
              </span>
            </button>
          );
        })}
      </div>
      {!selectedId ? (
        <p className="design-direction-hint" role="status">点一张方向卡即可继续；推荐只表示首选，不代表已选择。</p>
      ) : null}
    </section>
  );
}
