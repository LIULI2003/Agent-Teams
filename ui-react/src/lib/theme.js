/**
 * 主题应用（2026-11-22 从 main.jsx 抽出，原 1384-1407 行）
 *
 * 把主题偏好（light / dark / system）落到 DOM 上：
 *   · <html data-ds-theme-source>  当前偏好来源
 *   · <html data-theme>            兼容老规则的明暗标记
 *   · <body data-ds-dark-theme>    新规则的明暗标记
 *   · localStorage["at.theme"]     记住选择
 *
 * system 模式下监听系统主题变化，切换时自动跟随。
 *
 * ★ 修了一个原代码的隐患：`themeMedia` 在 main.jsx 里从没声明过，
 *   赋值会创建隐式全局；ESM 是严格模式，那条路径（偏好 = system 且
 *   系统支持 matchMedia）一旦走到就会抛 ReferenceError。
 *   这里显式声明成模块级变量。
 */

let themeMedia = null

export function applyTheme(pref) {
  const p = ["light", "dark", "system"].includes(String(pref)) ? String(pref) : "system";
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const systemDark = p === "system" && !!mq?.matches;
  const dark = p === "dark" || systemDark;
  document.documentElement.dataset.dsThemeSource = p;
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  document.body.toggleAttribute("data-ds-dark-theme", dark);
  // 兼容历史遗留：老版开关是 :root[data-theme]（本仓库早期规则仍在用）
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  try {
    localStorage.setItem("at.theme", p);
  } catch (e) {}
  if (themeMedia) {
    themeMedia.removeEventListener("change", themeMedia._fn);
    themeMedia = null;
  }
  if (p === "system" && mq) {
    const fn = () => applyTheme("system");
    mq.addEventListener("change", fn);
    themeMedia = mq;
    themeMedia._fn = fn;
  }
}
