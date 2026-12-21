/**
 * 组件抽屉：只列**项目里真实存在的组件文件**（后端 uiDesignBrief 的 scan.componentFiles）。
 *
 * ★ 2026-12-06（B 方案）：不再从 Uiverse 拉社区素材 —— 那是随机通用组件，跟项目无关。
 *   现在只展示仓库 components / ui / widgets / shared 下的真实文件，选择后写进 design.kit。
 */
import { useEffect, useMemo, useState } from "react";

export function KitDrawer({ open = false, onClose, scan, direction, onSelectionChange }) {
  const components = useMemo(
    () => (Array.isArray(scan?.componentFiles) ? scan.componentFiles : []),
    [scan],
  );
  const [selected, setSelected] = useState("");

  useEffect(() => {
    if (!open) setSelected("");
  }, [open]);

  if (!open) return null;

  const choose = (file) => {
    const next = selected === file ? "" : file;
    setSelected(next);
    onSelectionChange?.({
      pageId: "",
      libraryId: direction?.libraryId || scan?.uiLibraryId || "",
      categories: next ? [{ category: "project", id: next }] : [],
    });
  };

  return (
    <aside className="kit-drawer" role="dialog" aria-modal="false" aria-label="组件抽屉">
      <header className="kit-drawer-head">
        <div>
          <b>组件抽屉</b>
          <span>
            {direction?.libraryName || scan?.uiLibraryName || "项目现有组件"} · {scan?.projectName || "当前项目"}
          </span>
        </div>
        <button type="button" onClick={onClose} aria-label="关闭组件抽屉">关闭</button>
      </header>
      <p className="kit-drawer-note">
        {components.length
          ? `项目里已存在 ${components.length} 个组件文件；优先复用它们，不要再拉社区素材。`
          : "项目里还没扫到组件文件（components / ui / widgets / shared 下的 .tsx/.jsx/.vue/.svelte）。"}
      </p>
      <div className="kit-drawer-body">
        {components.length ? (
          <div className="kit-project-components">
            {components.map((component) => {
              const active = selected === component.file;
              return (
                <article className={`kit-project-component${active ? " is-selected" : ""}`} key={component.file}>
                  <div className="kit-project-component-meta">
                    <b>{component.name}</b>
                    <code>{component.file}</code>
                  </div>
                  <button type="button" onClick={() => choose(component.file)}>
                    {active ? "已选" : "用这个"}
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="kit-drawer-empty">
            <b>没有扫到项目组件</b>
            <span>当前仓库 components / ui / widgets / shared 下没有组件文件。</span>
          </div>
        )}
      </div>
    </aside>
  );
}
