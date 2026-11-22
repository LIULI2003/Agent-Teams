/**
 * 下拉选择菜单（2026-11-22 从 main.jsx 抽出，原 3538-3583 行）
 *
 * 主题化的 select 替代品（原生 select 在 Electron 里样式不可控）。
 * 内容逐字复制，只加了 export。
 */
import { useEffect, useRef, useState } from "react";

export function MenuSelect({ value, options, onChange, minWidth = 140 }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const cur = options.find((o) => o.value === value) || options[0];
  return (
    <div className="menu-select" ref={ref} style={{ minWidth }}>
      <button type="button" className={"menu-select-btn" + (open ? " on" : "")} onClick={() => setOpen((v) => !v)}>
        <span>{cur ? cur.label : ""}</span>
        <span className="menu-select-caret">▾</span>
      </button>
      {open ? (
        <div className="menu-select-pop">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              className={"menu-select-item" + (o.value === value ? " on" : "")}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span className="menu-select-check">{o.value === value ? "✓" : ""}</span>
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
