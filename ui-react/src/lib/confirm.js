/**
 * 主题化弹窗：confirm / prompt 的 Promise 封装（2026-11-22 从 main.jsx 抽出）
 *
 * 为什么要抽：`SettingsPanel` / `TeamPanel` / `IdentityPanel` / `AgentPanel`
 * 这些配置面板全都用 appConfirm / appPrompt，它们要是留在 main.jsx 里，
 * 面板就搬不出去（会形成循环依赖）。
 *
 * 机制：listen 变量 + Host 组件。
 *   调用方 await appConfirm(msg)  →  把 resolve 塞进 listener
 *   <ConfirmHost /> 挂在 React 树里，收到后显示弹窗，用户点完调 resolve
 *   Host 没挂载时退回 window.confirm / window.prompt（浏览器里也能跑）
 *
 * 注意：一个页面只应该有一个 ConfirmHost / PromptHost（后挂载的会覆盖 listener）。
 */

let confirmListener = null
let promptListener = null

/** 主题化确认弹窗：替代原生 confirm()（系统白框不跟随应用主题）。返回 Promise<boolean> */
export const appConfirm = (msg) =>
  new Promise((resolve) => {
    if (confirmListener) confirmListener({ msg, resolve })
    else resolve(window.confirm(msg)) // ConfirmHost 未挂载时的兜底
  })

/** 主题化输入弹窗：替代原生 prompt()（Electron 里 prompt 不可靠） */
export const appPrompt = (title, value = '') =>
  new Promise((resolve) => {
    if (promptListener) promptListener({ title, value, resolve })
    else resolve(window.prompt(title, value))
  })

/** ConfirmHost 挂载时注册（返回注销函数） */
export function bindConfirmListener(fn) {
  confirmListener = fn
  return () => {
    confirmListener = null
  }
}

/** PromptHost 挂载时注册（返回注销函数） */
export function bindPromptListener(fn) {
  promptListener = fn
  return () => {
    promptListener = null
  }
}
