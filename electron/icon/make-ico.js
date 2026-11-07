// 把同目录的 icon-<size>.png 序列打包成 icon.ico。
// Windows Vista+ 的 ICO 目录项支持 PNG 负载（透明无损），256px 用 0 表示。
// 用法：node make-ico.js
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const sizes = [256, 128, 64, 48, 32, 16];
const pngs = sizes.map((s) => {
  const p = path.join(dir, `icon-${s}.png`);
  if (!fs.existsSync(p)) {
    console.error("[make-ico] 缺少 " + p + "（先用 GDI+ 缩放生成各尺寸）");
    process.exit(1);
  }
  return { s, data: fs.readFileSync(p) };
});

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type = icon
header.writeUInt16LE(pngs.length, 4);

const entries = [];
const blocks = [];
let offset = 6 + 16 * pngs.length;
for (const { s, data } of pngs) {
  const e = Buffer.alloc(16);
  e.writeUInt8(s >= 256 ? 0 : s, 0); // width
  e.writeUInt8(s >= 256 ? 0 : s, 1); // height
  e.writeUInt16LE(1, 4);  // color planes
  e.writeUInt16LE(32, 6); // bits per pixel
  e.writeUInt32LE(data.length, 8);
  e.writeUInt32LE(offset, 12);
  entries.push(e);
  blocks.push(data);
  offset += data.length;
}

const out = path.join(dir, "icon.ico");
fs.writeFileSync(out, Buffer.concat([header, ...entries, ...blocks]));
console.log("[make-ico] icon.ico 完成：" + fs.statSync(out).size + " bytes（" + sizes.join("/") + "）");
