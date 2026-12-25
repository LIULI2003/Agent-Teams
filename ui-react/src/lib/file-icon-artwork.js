/**
 * 图标主题的资产清单（2026-12-25）
 *
 * 按 type 查三类资产：
 *   · CODE_TYPES        markdown/code-file-icon-artwork.ts 里那 48 枚品牌图标（直接引用，不复制一份）；
 *   · TRADITIONAL_TYPES markdown/FileTypeIcon.tsx 的文档形图标（图片 / 视频 / PDF / Office / Markdown…）；
 *   · 本文件补的：EXTRA_TILES（20×20 圆角方块，和品牌图标同一套画法）、
 *     DOC_ICONS（28×28 文档形，和图片 / PDF 同一套画法）。
 *
 * 纯数据：node 里能直接 import（验收脚本要钉「33 种语言每一种都有资产」）。
 */
import { CODE_FILE_ARTWORK } from "../markdown/code-file-icon-artwork.ts";

/** 只认表里自己有的键（文件名撞上 Object 原型成员时不能把函数当图标）。 */
const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "");

/** 主题自带的 48 枚品牌图标。 */
export const CODE_TYPES = new Set(Object.keys(CODE_FILE_ARTWORK));

/** markdown/FileTypeIcon.tsx 能画的文档形图标。 */
export const TRADITIONAL_TYPES = new Set([
  "code", "excel", "folder", "html", "image", "markdown", "other", "pdf", "ppt", "video", "word",
]);

/**
 * 主题里没有、这里补的方块图标。
 * 画法照抄主题里 css / ini / env 那几枚：18×18 圆角方块（rx=4）+ 居中粗体字。
 */
export const EXTRA_TILES = {
  bat: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#C1F12E"/><text x="10" y="12.9" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="900" fill="#1F2328">BAT</text>',
  scss: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#CD6799"/><text x="10" y="12.9" text-anchor="middle" font-family="Arial,sans-serif" font-size="5" font-weight="900" fill="#fff">SCSS</text>',
  less: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#1D365D"/><text x="10" y="12.9" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.4" font-weight="900" fill="#fff">LESS</text>',
  astro: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FF5D01"/><text x="10" y="12.7" text-anchor="middle" font-family="Arial,sans-serif" font-size="4.2" font-weight="900" fill="#fff">ASTRO</text>',
  gradle: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#02303A"/><text x="10" y="12.7" text-anchor="middle" font-family="Arial,sans-serif" font-size="4" font-weight="900" fill="#fff">GRADLE</text>',
  maven: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#C71A36"/><text x="10" y="12.9" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="900" fill="#fff">MVN</text>',
};

/**
 * 文档形图标的骨架（和 markdown/FileTypeIcon.tsx 同一套几何）：
 * 28×28 的纸 + 右上折角 + 中间的记号。记号画在 (14,16) 附近，用 currentColor（渲染时给白色）。
 */
export const FILE_BODY = "M8.48924 28H19.5108C21.6479 28 22.7165 28 23.5594 27.6509C24.6833 27.1853 25.5762 26.2924 26.0417 25.1685C26.3909 24.3256 26.3909 23.257 26.3909 21.1199V8.79443C26.3909 8.32877 26.3909 8.09593 26.3471 7.87507C26.2887 7.58058 26.173 7.30042 26.0067 7.05048C25.882 6.86303 25.7177 6.69799 25.3893 6.36792L20.0611 1.01354C19.7304 0.681235 19.5651 0.515081 19.3769 0.38885C19.126 0.220541 18.8443 0.103463 18.5481 0.0443412C18.3259 0 18.0915 0 17.6226 0H8.48924C6.35209 0 5.28351 0 4.4406 0.349145C3.31672 0.814671 2.4238 1.70759 1.95828 2.83147C1.60913 3.67438 1.60913 4.74296 1.60913 6.88011V21.1199C1.60913 23.257 1.60913 24.3256 1.95828 25.1685C2.4238 26.2924 3.31672 27.1853 4.4406 27.6509C5.28351 28 6.35209 28 8.48924 28Z";
export const FILE_FOLD = "M26.3909 7.37445L19.0525 0V3.77445C19.0525 4.89271 19.0525 5.45184 19.2352 5.89289C19.4788 6.48096 19.946 6.94818 20.5341 7.19176C20.9751 7.37445 21.5342 7.37445 22.6525 7.37445H26.3909Z";
export const FILE_MARK_TRANSFORM = "translate(14 16) scale(1.12) translate(-14 -16)";

/** 主题里没有、这里补的文档形图标（颜色取 lib/file-icon-theme.js 的 TYPE_COLOR）。 */
export const DOC_ICONS = {
  archive: { mark: '<text x="14" y="18.1" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="700" fill="currentColor">ZIP</text>' },
  binary: { mark: '<text x="14" y="18.1" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="700" fill="currentColor">BIN</text>' },
  font: { mark: '<text x="14" y="18.3" text-anchor="middle" font-family="Arial,sans-serif" font-size="7" font-weight="700" fill="currentColor">Aa</text>' },
  log: { mark: '<text x="14" y="18.1" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="700" fill="currentColor">LOG</text>' },
  license: { mark: '<text x="14" y="18.1" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.6" font-weight="700" fill="currentColor">LIC</text>' },
  audio: {
    mark: '<path d="M12.7 18.3V11.7l5-1.1v6.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'
      + '<circle cx="11.4" cy="18.3" r="1.5" fill="currentColor"/><circle cx="16.4" cy="17.2" r="1.5" fill="currentColor"/>',
  },
  lock: {
    mark: '<rect x="10.3" y="15" width="7.4" height="5.4" rx="1.2" fill="currentColor"/>'
      + '<path d="M11.9 15v-1.6a2.1 2.1 0 0 1 4.2 0V15" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  },
  database: {
    mark: '<ellipse cx="14" cy="12.6" rx="4.2" ry="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/>'
      + '<path d="M9.8 12.6v6.4c0 .94 1.88 1.7 4.2 1.7s4.2-.76 4.2-1.7v-6.4" fill="none" stroke="currentColor" stroke-width="1.3"/>'
      + '<path d="M9.8 15.8c0 .94 1.88 1.7 4.2 1.7s4.2-.76 4.2-1.7" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  },
};

/** 这个 type 有没有资产可画（验收脚本用它钉覆盖）。 */
export function hasArtwork(type) {
  return (
    CODE_TYPES.has(type) ||
    TRADITIONAL_TYPES.has(type) ||
    own(EXTRA_TILES, type) !== "" ||
    own(DOC_ICONS, type) !== ""
  );
}
