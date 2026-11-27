/**
 * 文件树三件套（2026-11-22 从 main.jsx 抽出，原 5395-5838 行）
 *
 *   FileGlyph  按文件类型画 SVG 图标（Trae 风格，Material 配色）
 *   DARCULA    代码高亮配色映射（深色 → 浅色主题）
 *   TreeRows   文件树的一行（可展开，目录/文件/隔离区标记）
 *   FpIcon     文件面板工具栏的小图标集
 *
 * 内容逐字复制（连注释和配色映射一起），只加了 export。
 * 依赖：fileMeta（lib/tools.js）。
 */
import { fileMeta } from "../lib/tools.js";

export function FileGlyph({ kind, color = "#8B949E", size = 15, isOpenFolder = false }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" };
  const stroke = { fill: "none", stroke: color, strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" };

  if (kind === "term") {
    // 终端：方框 + >_ （和工具栏里那个图标同族）
    return (
      <svg {...p} {...st}>
        <rect x="1.8" y="3" width="12.4" height="10" rx="2" />
        <path d="M4.4 6.4 6.6 8.2 4.4 10" />
        <path d="M8.2 10.2h3.2" />
      </svg>
    );
  }
  if (kind === "folder") {
    // ★ 2026-11-21 按用户要求改回"描边文件夹"（实心太蓝了）：
    //   平时灰色描边；只有"当前这一级"（刚点开的那个）用蓝色描边。
    //   展开态用开口轮廓，收起态用平口轮廓，靠形状区分，不靠填充。
    return (
      <svg {...p} aria-hidden="true">
        <path
          d="M1.9 12.1V4.5c0-.5.4-.9.9-.9h3.1l1.3 1.5h6c.5 0 .9.4.9.9v6.1"
          fill="none"
          stroke={color}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={
            isOpenFolder
              ? "M1.9 7.2h12.2l-1.1 5.2c-.1.45-.5.75-.95.75H3.9c-.45 0-.85-.3-.95-.75z"
              : "M1.9 7.2h12.2v4.95c0 .5-.4.9-.9.9H2.8c-.5 0-.9-.4-.9-.9z"
          }
          fill={isOpenFolder ? color : "none"}
          fillOpacity={isOpenFolder ? 0.12 : 0}
          stroke={color}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "java") {
    return (
      <svg {...p} {...stroke}>
        <path d="M9.6 1.8c1.4 1-.4 1.9-1 2.6" />
        <path d="M4.2 7.6h8.2v3.1a2.8 2.8 0 0 1-2.8 2.8H7a2.8 2.8 0 0 1-2.8-2.8z" />
        <path d="M12.4 8.8h.7a1.4 1.4 0 0 1 0 2.8h-.7" />
      </svg>
    );
  }
  if (kind === "kotlin") {
    return (<svg {...p}><path d="M2 2h12L8 8l6 6H2z" fill={color} /></svg>);
  }
  if (kind === "python") {
    return (
      <svg {...p} {...stroke}>
        <path d="M8 1.8c-2 0-2.6.7-2.6 1.7v1.3h4.4v.8H4.3c-1.4 0-2.4.9-2.4 2.6s.9 2.6 1.9 2.6h1v-1.6c0-1.4 1-2.2 2.4-2.2h2.6c1.2 0 2-.8 2-2V3.5c0-1-1.2-1.7-2.6-1.7z" />
        <circle cx="6.6" cy="3.1" r=".6" fill={color} stroke="none" />
      </svg>
    );
  }
  if (kind === "go") {
    return (
      <svg {...p} {...stroke}>
        <circle cx="5.4" cy="8" r="3" />
        <circle cx="11.4" cy="8" r="2.4" />
      </svg>
    );
  }
  if (kind === "rust") {
    return (
      <svg {...p} {...stroke}>
        <circle cx="8" cy="8" r="5.4" />
        <path d="M6.2 5.4h2.2a1.6 1.6 0 0 1 0 3.2H6.2v-3.2zm0 3.2v2.4m2.2-2.4 1.8 2.4" />
      </svg>
    );
  }
  if (kind === "ruby") {
    return (<svg {...p}><path d="M3 5.4 8 1.8l5 3.6-5 8.8z" fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round" /><path d="M3 5.4h10L8 14.2z" fill={color} opacity=".25" /></svg>);
  }
  if (kind === "php") {
    return (<svg {...p}><ellipse cx="8" cy="8" rx="6.6" ry="4" fill="none" stroke={color} strokeWidth="1.2" /><text x="8" y="8.4" textAnchor="middle" fontSize="5" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">php</text></svg>);
  }
  if (kind === "swift") {
    return (<svg {...p}><path d="M2.4 11.6c3.4 1.4 7.6.4 9.8-2.4-2.2.6-4.6.2-6.4-1.2 2 .4 3.8 0 5-1-2.6-.2-5.4-1.8-6.6-3.8 1.6 1 3.4 1.6 5 1.6-1.6-1.2-2.8-2.4-3.2-3.6 2.6 2 5.4 5.4 5.8 8.4" fill="none" stroke={color} strokeWidth="1.2" strokeLinecap="round" /></svg>);
  }
  if (kind === "csharp") {
    return (<svg {...p}><text x="8" y="8" textAnchor="middle" dominantBaseline="central" fontSize="8" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">C#</text></svg>);
  }
  if (kind === "md") {
    // ★ 2026-11-21：照 Trae（Material Icon Theme）的观感 —— 蓝底白字 M↓，
    //   但把比例重做了一版：圆角 2.2、M 与箭头分开画、整体居中，不再是"补丁方块"。
    return (
      <svg {...p}>
        <rect x="1" y="3.1" width="14" height="9.8" rx="2.2" fill="#42A5F5" />
        <path
          d="M3.5 10.4V5.9l1.65 2.1L6.8 5.9v4.5"
          stroke="#fff"
          strokeWidth="1.25"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M10.9 5.9v4.3m0 0-1.45-1.55m1.45 1.55 1.45-1.55"
          stroke="#fff"
          strokeWidth="1.25"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "json") {
    return (
      <svg {...p} fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6.1 2.9c-1.5 0-1.7.9-1.7 1.8 0 1.3-.4 2-1.6 2.3 1.2.3 1.6 1 1.6 2.3 0 .9.2 1.8 1.7 1.8" />
        <path d="M9.9 2.9c1.5 0 1.7.9 1.7 1.8 0 1.3.4 2 1.6 2.3-1.2.3-1.6 1-1.6 2.3 0 .9-.2 1.8-1.7 1.8" />
        <circle cx="8" cy="8" r="0.8" fill={color} stroke="none" />
      </svg>
    );
  }
  if (kind === "vue") {
    return (<svg {...p}><path d="M1.6 3.4h3.2L8 8.6l3.2-5.2h3.2L8 13.4z" fill={color} /><path d="M4.9 3.4h1.7L8 5.9l1.4-2.5h1.7L8 8.6z" fill="#fff" opacity=".9" /></svg>);
  }
  if (kind === "svelte") {
    return (<svg {...p}><path d="M12.4 3.6c-1.4-2-4.4-2.2-6.2-.6L4 4.8c-1.4 1.2-1.4 3.2 0 4.4" fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" /><path d="M6.6 15c1.4 2 4.4 2.2 6.2.6l2.2-1.8" fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" /></svg>);
  }
  if (kind === "astro") {
    return (<svg {...p} {...stroke}><path d="M8 1.8 2.6 13h10.8z" /><circle cx="8" cy="9.6" r="1.4" fill={color} stroke="none" /></svg>);
  }
  if (kind === "ts" || kind === "js") {
    return (
      <svg {...p}>
        <rect x="1.6" y="1.6" width="12.8" height="12.8" rx="2" fill={kind === "ts" ? "#3178C6" : "#E8C547"} />
        <text x="8" y="8.2" textAnchor="middle" dominantBaseline="central" fontSize="6.6" fontWeight="700" fill={kind === "ts" ? "#fff" : "#3B3B1A"} fontFamily="ui-monospace, monospace">
          {kind === "ts" ? "TS" : "JS"}
        </text>
      </svg>
    );
  }
  if (kind === "html" || kind === "xml") {
    return (<svg {...p} {...stroke} strokeWidth="1.4"><path d="M5.6 4.6 2.6 8l3 3.4M10.4 4.6 13.4 8l-3 3.4" /></svg>);
  }
  if (kind === "svg") {
    return (<svg {...p} {...stroke}><path d="M8 1.8 3 4.4v4.2c0 3 2.2 5 5 5.6 2.8-.6 5-2.6 5-5.6V4.4z" /><path d="M5.6 8.4 7.4 10l3-3.2" /></svg>);
  }
  if (kind === "css") {
    return (<svg {...p} {...stroke} strokeWidth="1.4"><path d="M3.4 3.4h9.2l-1 9.2H4.4z" /><path d="M5.6 6.2h4.8" /></svg>);
  }
  if (kind === "yaml") {
    return (<svg {...p} {...stroke}><path d="M3.4 4.2 6.6 8v4m0 0v-4l3.2-3.8" /><circle cx="6.6" cy="12" r="1" fill={color} stroke="none" /></svg>);
  }
  if (kind === "sql") {
    return (<svg {...p} {...stroke}><ellipse cx="8" cy="4.2" rx="5.2" ry="2.1" /><path d="M2.8 4.2v7.4c0 1.2 2.3 2.1 5.2 2.1s5.2-.9 5.2-2.1V4.2" /><path d="M2.8 7.9c0 1.2 2.3 2.1 5.2 2.1s5.2-.9 5.2-2.1" /></svg>);
  }
  if (kind === "shell") {
    return (<svg {...p} {...stroke}><rect x="1.8" y="3" width="12.4" height="10" rx="1.5" /><path d="M4.4 6.4 6.4 8l-2 1.6M8.6 10h3" /></svg>);
  }
  if (kind === "docker") {
    return (<svg {...p}><rect x="2.4" y="7" width="2.4" height="2.4" fill={color} /><rect x="5.4" y="7" width="2.4" height="2.4" fill={color} /><rect x="5.4" y="4.2" width="2.4" height="2.4" fill={color} /><rect x="8.4" y="7" width="2.4" height="2.4" fill={color} /><path d="M1.6 9.8h12.2c-.4 2.3-2.6 3.8-5.6 3.8-2.8 0-4.8-1.2-5.4-3.2z" fill={color} opacity=".55" /></svg>);
  }
  if (kind === "git") {
    return (<svg {...p} {...stroke}><circle cx="4.4" cy="3.8" r="1.6" /><circle cx="4.4" cy="12.2" r="1.6" /><circle cx="11.6" cy="6.2" r="1.6" /><path d="M4.4 5.4v5.2M11.6 7.8c0 2.4-2.6 2.6-4.4 2.9" /></svg>);
  }
  if (kind === "make" || kind === "gradle") {
    return (<svg {...p} {...stroke}><path d="M2.6 12.4 8 3.2l5.4 9.2z" /><path d="M5.6 9.6h4.8" /></svg>);
  }
  if (kind === "npm" || kind === "maven" || kind === "license") {
    const label = kind === "npm" ? "npm" : kind === "maven" ? "mvn" : "©";
    return (<svg {...p}><rect x="1.4" y="3" width="13.2" height="10" rx="1.6" fill="none" stroke={color} strokeWidth="1.2" /><text x="8" y="8.4" textAnchor="middle" dominantBaseline="central" fontSize="5.4" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">{label}</text></svg>);
  }
  if (kind === "config") {
    return (<svg {...p} {...stroke}><circle cx="8" cy="8" r="2" /><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4" /></svg>);
  }
  if (kind === "image") {
    return (<svg {...p} {...stroke}><rect x="2" y="3" width="12" height="10" rx="1.6" /><circle cx="5.6" cy="6.3" r="1.1" fill={color} stroke="none" /><path d="M2.6 11.2 6 8.2l2.2 2 1.8-1.6 3.2 2.6" /></svg>);
  }
  if (kind === "video") {
    return (<svg {...p} {...stroke}><rect x="1.8" y="3.6" width="12.4" height="8.8" rx="1.6" /><path d="M6.6 6.2 10.4 8l-3.8 1.8z" fill={color} /></svg>);
  }
  if (kind === "audio") {
    return (<svg {...p} {...stroke}><path d="M6 11.4V4.6l5.4-1.2v6.6" /><circle cx="4.6" cy="11.6" r="1.5" fill={color} /><circle cx="10" cy="10" r="1.5" fill={color} /></svg>);
  }
  if (kind === "pdf" || kind === "word" || kind === "excel" || kind === "ppt") {
    const label = kind === "pdf" ? "PDF" : kind === "word" ? "W" : kind === "excel" ? "X" : "P";
    return (<svg {...p}><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" /><text x="8" y="10" textAnchor="middle" fontSize="4.6" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">{label}</text></svg>);
  }
  if (kind === "csv") {
    return (<svg {...p} {...stroke}><rect x="2" y="3.4" width="12" height="9.2" rx="1.2" /><path d="M2 6.6h12M2 9.4h12M6 3.4v9.2M10 3.4v9.2" /></svg>);
  }
  if (kind === "font") {
    return (<svg {...p}><text x="8" y="8.4" textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="700" fill={color} fontFamily="serif">A</text></svg>);
  }
  if (kind === "archive") {
    return (<svg {...p} {...stroke}><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.4" /><path d="M2.2 6.2h11.6M8 2.6v3.6" /><rect x="6.8" y="8" width="2.4" height="3" fill={color} stroke="none" /></svg>);
  }
  if (kind === "binary") {
    return (<svg {...p} {...stroke}><rect x="2" y="2.4" width="12" height="11.2" rx="1.4" /><path d="M5.4 6h.01M10.6 6h.01M5.4 10h5.2" /></svg>);
  }
  if (kind === "lock") {
    return (<svg {...p} {...stroke}><rect x="3.4" y="7" width="9.2" height="6.6" rx="1.4" /><path d="M5.8 7V5.2a2.2 2.2 0 0 1 4.4 0V7" /></svg>);
  }
  if (kind === "code") {
    return (<svg {...p} {...stroke} strokeWidth="1.35"><path d="M5.4 4.4 3 8l2.4 3.6M10.6 4.4 13 8l-2.4 3.6" /></svg>);
  }
  // text / 未知
  return (
    <svg {...p} fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round">
      <path d="M4 1.9h5l3 3v9.2H4z" />
      <path d="M9 1.9v3.2h3" />
    </svg>
  );
}

// ── 代码配色：把引擎（syntect）的调色板映射到 IDEA Darcula ──
export const DARCULA = {
  "#b48ead": "#0033B3", // 关键字
  "#8fa1b3": "#00627A", // 函数 / 方法名
  "#c0c5ce": "#1A1A1A", // 普通文本
  "#a3be8c": "#067D17", // 字符串
  "#65737e": "#8C8C8C", // 注释
  "#d08770": "#1750EB", // 数字
  "#bf616a": "#0033B3", // 常量 / 类型
  "#96b5b4": "#7A3E9D", // 类名
  "#ebcb8b": "#1750EB", // 数字（备用）
  "#4f5b66": "#8C8C8C",
};

/** 侧栏文件面板：浏览工作区文件夹；点文件 → 标记当前文件并转到代码面板 */
export function TreeRows({ path, depth, tree, open, toggle, onOpenFile, probs, onContextMenu, activeDir = "" }) {
  const entries = tree[path] || [];
  return (
    <>
      {entries.map((e) => {
        const isOpen = !!open[e.path];
        const m = fileMeta(e.name);
        return (
          <div key={e.path}>
            <button
              className={"tree-item" + (e.dir ? " dir" : "")}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => (e.dir ? toggle(e.path) : e.pending ? null : onOpenFile(e))}
              onContextMenu={(ev) => onContextMenu && onContextMenu(ev, e.path, e.name, !!e.dir)}
              title={e.path}
            >
              {e.dir ? (
                <span className="tree-caret">{isOpen ? "▾" : "▸"}</span>
              ) : (
                <span className="tree-caret" />
              )}
              {e.dir ? (
                <span className="tree-folder">
                  {/* 2026-11-21：描边文件夹；只有当前活动目录是蓝的，其余灰 */}
                  <FileGlyph
                    kind="folder"
                    size={15}
                    color={activeDir === e.path ? "#3F7EF5" : "#9AA3B2"}
                    isOpenFolder={isOpen}
                  />
                </span>
              ) : (
                <span className="ft-icon" style={{ color: m.color }}>
                  <FileGlyph kind={m.kind} color={m.color} size={15} />
                </span>
              )}
              {/* 文件名统一文字色，颜色只留给图标 —— 彩色文件名会让整列看着很花 */}
              <span className="tree-name">{e.name}</span>
              {!e.dir && (
                <span className="tree-badge-wrap">
                  {(() => {
                    const hit = (probs || []).filter((p) => String(p.file || "").split(/[\\/]/).pop() === e.name);
                    const errs = hit.filter((p) => p.severity === "error").length;
                    const warns = hit.filter((p) => p.severity === "warning").length;
                    if (!errs && !warns) return null;
                    return (
                      <>
                        {errs ? <span className="tree-badge-e">{errs}</span> : null}
                        {warns ? <span className="tree-badge-w">{warns}</span> : null}
                      </>
                    );
                  })()}
                </span>
              )}
              {/* 「写入中」角标已移除（2026-11-07 用户要求）：
                  目录/文件只反映磁盘真实状态，不显示推测中的条目 */}
              {!e.dir && (e.pending ? <span className="tree-pending">隔离区</span> : (
                // ★ 2026-11-22 修：以前是 Math.max(1, round(size/1024)) —— 任何小于 1KB 的文件
                //   都会被显示成 "1K"（.npmrc 实际 17 字节也标 1K，看着莫名其妙）。
                <span className="tree-size">
                  {Number(e.size) < 1024 ? `${Number(e.size) || 0}B` : `${Math.round(Number(e.size) / 1024)}K`}
                </span>
              ))}
            </button>
            {e.dir && isOpen ? (
              <TreeRows
                path={e.path}
                depth={depth + 1}
                tree={tree}
                open={open}
                toggle={toggle}
                onOpenFile={onOpenFile}
                probs={probs}
                onContextMenu={onContextMenu}
                activeDir={activeDir}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** 侧栏文件面板：分级浏览工作区文件夹；点文件 → 代码面板打开标签 */
/** 文件区工具栏图标：统一 16×16 线性图标，替代原先的 emoji / 汉字字符。
    原来的 📂 是彩色 emoji（跟旁边单色字符混排，基线和视觉重量都对不齐），
    ⟳ / ⚠ 在不同系统上字形也不同 —— 统一成 SVG 才能保证每个平台长得一样。 */
export function FpIcon({ kind, size = 14 }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" };
  const st = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" };
  if (kind === "term") {
    return (
      <svg {...p} {...st}>
        <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2" />
        <path d="M4.6 6.8 6.6 8.4 4.6 10" />
        <path d="M8.4 10.2h3" />
      </svg>
    );
  }
  if (kind === "folder") {
    return (
      <svg {...p} {...st}>
        <path d="M1.6 12.2V4.1c0-.6.5-1 1-1h3.2l1.3 1.5h5.2c.6 0 1 .4 1 1v6.6c0 .6-.4 1-1 1H2.6c-.5 0-1-.4-1-1z" />
      </svg>
    );
  }
  if (kind === "up") {
    return (
      <svg {...p} {...st}>
        <path d="M8 12.6V3.4" />
        <path d="M4.2 7.2 8 3.4l3.8 3.8" />
      </svg>
    );
  }
  if (kind === "refresh") {
    return (
      <svg {...p} {...st}>
        <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7" />
        <path d="M13.4 2.6v3.1h-3.1" />
      </svg>
    );
  }
  if (kind === "search") {
    return (
      <svg {...p} {...st}>
        <circle cx="6.8" cy="6.8" r="4.1" />
        <path d="m9.8 9.8 3.2 3.2" />
      </svg>
    );
  }
  if (kind === "diagnose") {
    return (
      <svg {...p} {...st}>
        <path d="M8 2.6 14.2 13H1.8z" />
        <path d="M8 6.6v3.1" />
        <path d="M8 11.6h.01" strokeWidth="1.7" />
      </svg>
    );
  }
  if (kind === "more") {
    return (
      <svg {...p} fill="currentColor" stroke="none">
        <circle cx="3.4" cy="8" r="1.15" />
        <circle cx="8" cy="8" r="1.15" />
        <circle cx="12.6" cy="8" r="1.15" />
      </svg>
    );
  }
  /* 下拉菜单里的四个动作图标：同样是 16×16 线性，跟工具栏图标一套画法 */
  if (kind === "build") {
    return (
      <svg {...p} {...st}>
        <path d="M9.4 2.6 13.4 6.6l-1.7 1.7-4-4z" />
        <path d="M8.2 3.8 5.9 6.1l1.3 1.3L9.5 5z" />
        <path d="M2.6 13.4 7.9 8.1l1.4 1.4-5.3 5.3H2.6z" />
      </svg>
    );
  }
  if (kind === "test") {
    return (
      <svg {...p} {...st}>
        <path d="M2.8 8.4 6 11.6l7.2-7.2" />
      </svg>
    );
  }
  if (kind === "run") {
    return (
      <svg {...p} {...st}>
        <path d="M5.2 3.4 12.4 8l-7.2 4.6z" />
      </svg>
    );
  }
  if (kind === "stop") {
    return (
      <svg {...p} {...st}>
        <rect x="4" y="4" width="8" height="8" rx="1.4" />
      </svg>
    );
  }
  /* ⑲ 收起面板：圆角矩形 + 右侧一道竖线（示意"把右侧这一条折回去"）。
     几何照着用户给的参考图标 1:1 描出来（24×20 栅格，实测像素）：
       外框 x=0..23 / y=0..19，圆角 rx=4，线宽 2
       竖线 x=17..18（线宽 2），上下贯穿，距右边框留 3px 间隙
     所以这个图标画的是"右边一条窄栏"—— 面板在窗口右侧，折回去的方向对得上。 */
  if (kind === "panel") {
    return (
      <svg {...p} width={Math.round(size * 1.2)} height={size} viewBox="0 0 24 20" {...st} strokeWidth={2}>
        <rect x="1" y="1" width="22" height="18" rx="4" />
        <path d="M17 2v16" />
      </svg>
    );
  }
  /* 代码：一对尖括号 + 中间一道斜线，示意"代码编辑区" */
  if (kind === "code") {
    return (
      <svg {...p} {...st}>
        <path d="M5.4 4.4 2.6 8l2.8 3.6" />
        <path d="M10.6 4.4 13.4 8l-2.8 3.6" />
        <path d="M9 3.2l-2 9.6" />
      </svg>
    );
  }
  /* 任务图：三个节点用两条边连起来，示意依赖 DAG */
  if (kind === "dag") {
    return (
      <svg {...p} {...st}>
        <circle cx="3.2" cy="4.4" r="1.5" />
        <circle cx="12.8" cy="4.4" r="1.5" />
        <circle cx="8" cy="12.2" r="1.5" />
        <path d="M4.6 5.2 11.4 5.2" />
        <path d="M4.2 5.7 7.3 10.8" />
        <path d="M11.8 5.7 8.7 10.8" />
      </svg>
    );
  }
  return null;
}
