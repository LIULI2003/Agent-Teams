/**
 * 文件图标（2026-12-25）：一套主题，三类资产（见 lib/file-icon-artwork.js）。
 *
 * 调用方只给 type（lib/file-icon-theme.js 里 resolveFileIcon 的结果），不用给颜色 ——
 * 品牌图标是全彩的，文档形图标的颜色在主题的 TYPE_COLOR 里。
 */
import { FileTypeIcon } from "../markdown/FileTypeIcon.tsx";
import {
  CODE_TYPES,
  DOC_ICONS,
  EXTRA_TILES,
  FILE_BODY,
  FILE_FOLD,
  FILE_MARK_TRANSFORM,
  TRADITIONAL_TYPES,
} from "../lib/file-icon-artwork.js";
import { TYPE_COLOR } from "../lib/file-icon-theme.js";

const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "");

export function FileIcon({ type, size = 15 }) {
  // 主题自带的 48 枚品牌图标 + 文档形图标：交给 markdown 那边的组件画（它管渐变 id 与配色令牌）。
  if (CODE_TYPES.has(type) || TRADITIONAL_TYPES.has(type)) return <FileTypeIcon kind={type} size={size} />;

  const tile = own(EXTRA_TILES, type);
  if (tile) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: tile }}
      />
    );
  }

  const doc = own(DOC_ICONS, type);
  if (doc) {
    const color = own(TYPE_COLOR, type) || "#8B949E";
    const inner =
      `<path d="${FILE_BODY}" fill="${color}"/>` +
      `<path d="${FILE_FOLD}" fill="#fff" fill-opacity=".7"/>` +
      `<g color="#fff" transform="${FILE_MARK_TRANSFORM}">${doc.mark}</g>`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: inner }}
      />
    );
  }

  // 主题里没有的 type：一律退回「其它」那枚灰文档，不猜。
  return <FileTypeIcon kind="other" size={size} />;
}
