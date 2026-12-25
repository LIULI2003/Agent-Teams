/**
 * 文件树三件套（2026-11-22 从 main.jsx 抽出，原 5395-5838 行）
 *
 *   FileGlyph  目录 / 终端两枚线性图标；文件图标一律交给图标主题（components/file-icon.jsx）
 *   DARCULA    代码高亮配色映射（深色 → 浅色主题）
 *   TreeRows   文件树的一行（可展开，目录/文件/隔离区标记）
 *   FpIcon     文件面板工具栏的小图标集
 *
 * 内容逐字复制（连注释和配色映射一起），只加了 export。
 * 依赖：fileMeta（lib/tools.js）—— 它现在返回图标主题里的类型 id。
 *
 * 2026-12-25：原来这里有二十来种手画的线性文件图标（java / kotlin / python / go / rust …），
 * 靠 constants.js 的 FILE_TYPES 猜种类，认不出的扩展名全是同一枚灰文档；
 * 现在整套换成图标主题（lib/file-icon-theme.js），按语言给图标 ——
 * 手画的那批连同 FILE_TYPES / SPECIAL_FILES 一起删掉了。
 */
import { fileMeta } from "../lib/tools.js";
import { FileIcon } from "./file-icon.jsx";

export function FileGlyph({ kind, color = "#8B949E", size = 15, isOpenFolder = false }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" };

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

  // 文件图标：整套走图标主题（lib/file-icon-theme.js 按语言给 type，components/file-icon.jsx 负责画）。
  // 2026-12-25 之前这里是二十来种手画的线性图标，现在只留目录这一枚。
  return <FileIcon type={kind} size={size} />;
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
