/**
 * Monaco 代码区主题。
 *
 * 代码颜色来自完整的 Ayu Light / Ayu Dark 开源 TextMate 主题；这里只负责
 * 跟随应用明暗模式并定义 Monaco 主题。工作台、文件树等业务 UI 仍使用应用
 * 自己的主题变量。
 */
import { codeThemeProfile } from "./code-theme.js";

/** 根据当前明暗模式定义唯一的 `agentteams` 代码主题；返回主题名。 */
export function defineAgentTeamsTheme(monaco) {
  const dark = document.body.hasAttribute("data-ds-dark-theme");
  const profile = codeThemeProfile(dark);

  monaco.editor.defineTheme(profile.name, {
    base: profile.base,
    inherit: false,
    rules: profile.rules,
    colors: profile.colors,
  });
  return profile.name;
}

/** 主题切换（body 属性 / 系统偏好）时回调，返回取消函数。 */
export function watchAgentTeamsTheme(onChange) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
  let mq = null;
  const onMedia = () => onChange();
  try {
    mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", onMedia);
  } catch {
    mq = null;
  }
  return () => {
    observer.disconnect();
    try {
      mq?.removeEventListener("change", onMedia);
    } catch {
      /* ignore */
    }
  };
}
