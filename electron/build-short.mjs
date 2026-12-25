#!/usr/bin/env node
/**
 * Windows 打包辅助：electron-builder 在长工作区里复制 engine/node_modules 会撞 260 字符。
 * 这里把项目根挂到一个短路径 junction，再从短路径构建，产物也放短路径。
 *
 * 用法：
 *   node build-short.mjs --dir        # 只打 win-unpacked，便于本地验证
 *   node build-short.mjs --nsis       # 打 Windows 安装程序（Setup.exe）—— 默认分发形态
 *   node build-short.mjs --nsis --lite # 精简版安装程序：不带 Java 语言服务（省 ~390MB）
 *   node build-short.mjs --zip        # 仍可打 zip（不走安装流程，直接解压即用）
 *
 * 环境变量：
 *   AGENTTEAMS_BUILD_SHORT  短路径根，默认 C:\at-build
 *   AGENTTEAMS_BUILD_OUT    产物目录，默认 <short>\out（--lite 走 <short>\out-lite）
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(appDir, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
const product = pkg.build?.productName || "AgentTeams";
const shortRoot = process.env.AGENTTEAMS_BUILD_SHORT || "C:\\at-build";
/** 精简版：去掉 Java 语言服务链（.run/ls/jdtls131 + .run/jdk21 + .run/ls/node_modules，约 390MB）。
 *  代价是 Java 项目的 LSP 补全不可用 —— TypeScript / JavaScript 不受影响。 */
const lite = process.argv.includes("--lite");
// 精简版用独立产物目录，免得和标准版同名互相覆盖。
const outDir = process.env.AGENTTEAMS_BUILD_OUT || path.join(shortRoot, lite ? "out-lite" : "out");
if (process.argv.includes("--portable")) {
  console.error("portable target 已下线；请使用 --nsis 或 --dir");
  process.exit(1);
}
/** 目标：nsis（安装程序，默认）/ zip / dir（只解包目录）。 */
const target = process.argv.includes("--zip")
  ? "zip"
  : process.argv.includes("--dir")
    ? "dir"
    : "nsis"; // --nsis 或不带目标参数时，默认打安装程序

if (process.platform !== "win32") {
  console.error("build-short.mjs 只支持 Windows");
  process.exit(1);
}

fs.rmSync(shortRoot, { recursive: true, force: true, maxRetries: 3 });
fs.mkdirSync(shortRoot, { recursive: true });
const link = path.join(shortRoot, "src");
fs.symlinkSync(root, link, "junction");
fs.mkdirSync(outDir, { recursive: true });

const args = [
  "--yes",
  "electron-builder@26.18.0",
  "--win",
  target,
  "--config.electronDist=node_modules/electron/dist",
  `--config.directories.output=${outDir}`,
];

// --config 会整体接管 package.json 的 build 段：只要有任何要改的，就写一份完整配置。
const needConfig = lite || process.env.AGENTTEAMS_BUILD_AS_INVOKER === "1";
if (needConfig) {
  const cfg = JSON.parse(JSON.stringify(pkg.build ?? {}));
  if (lite) {
    cfg.extraResources = (cfg.extraResources ?? []).filter(
      (r) => !/\/\.run\//.test(r.from ?? ""),
    );
    // 精简版文件名带 -lite，避免与标准版同名。
    if (cfg.nsis) cfg.nsis.artifactName = "AgentTeams-Setup-${version}-lite.${ext}";
    console.log(
      `[build-short] 精简版：已剔除 ${(pkg.build?.extraResources ?? []).length - cfg.extraResources.length} 条 Java 语言服务资源`,
    );
  }
  if (process.env.AGENTTEAMS_BUILD_AS_INVOKER === "1") {
    cfg.win = { ...(cfg.win ?? {}), requestedExecutionLevel: "asInvoker" };
  }
  const cfgPath = path.join(outDir, "build-config.json");
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  args.push(`--config=${cfgPath}`);
}

console.log(`[build-short] ${shortRoot} -> ${root}`);
console.log(`[build-short] target=${target} out=${outDir}${lite ? " (lite)" : ""}`);
const r = spawnSync("npx", args, {
  cwd: path.join(link, "electron"),
  stdio: "inherit",
  shell: true,
});

// 保留 out，移除 src junction，避免链接指回工作区影响后续清理。
try {
  fs.rmSync(link, { recursive: true, force: true, maxRetries: 3 });
} catch {
  /* ignore */
}

if (r.status !== 0) process.exit(r.status || 1);

/** 产物路径：与 package.json 的 nsis.artifactName / 默认命名对齐。 */
function producedPath() {
  if (target === "zip") return path.join(outDir, `${product}-${pkg.version}-win.zip`);
  if (target === "dir") return path.join(outDir, "win-unpacked", `${product}.exe`);
  const name = lite
    ? `AgentTeams-Setup-${pkg.version}-lite.exe`
    : `AgentTeams-Setup-${pkg.version}.exe`;
  return path.join(outDir, name);
}
const produced = producedPath();
if (!fs.existsSync(produced)) {
  console.error(`[build-short] 构建结束但没找到产物：${produced}`);
  try {
    console.error(`[build-short] outDir 内容：`, fs.readdirSync(outDir).join(", "));
  } catch {
    /* ignore */
  }
  process.exit(1);
}
console.log(`[build-short] OK: ${produced}`);
