/**
 * 断点共享状态（2026-12-22）
 *
 * 断点有两个消费方：Monaco 编辑器（点左边距加/去断点、画红点）和调试面板
 * （列出断点、点一下跳过去）。两边要在同一个会话里看到同一份断点，
 * 所以这里做一个极简的发布订阅 —— 不引状态库，也不走后端（断点是本机状态）。
 *
 * 路径统一按「小写 + 反斜杠」存 —— Monaco 给的是 fsPath（反斜杠），
 * 面板那边可能是正斜杠，比较前先归一化，否则同一个文件会被当成两个。
 */

const listeners = new Set();

/** @type {{path: string, line: number, enabled: boolean, condition: string}[]} */
let items = [];

const norm = (p) => String(p || "").replace(/\//g, "\\").toLowerCase();

function notify() {
  for (const fn of [...listeners]) {
    try {
      fn(items);
    } catch {
      /* 单个订阅出错不影响其它 */
    }
  }
}

export function getBreakpoints() {
  return items;
}

/** 某个文件的断点（按行号升序）。 */
export function breakpointsFor(path) {
  const key = norm(path);
  return items.filter((b) => b.path === key).sort((a, b) => a.line - b.line);
}

/** 这一行上有没有断点（内部用）。 */
function hasBreakpoint(path, line) {
  const key = norm(path);
  return items.some((b) => b.path === key && b.line === Number(line));
}

/** 加一个断点（已存在就返回原样，不会重复加）。 */
function addBreakpoint(path, line, condition = "") {
  const key = norm(path);
  const n = Number(line);
  if (!key || !Number.isFinite(n) || n < 1) return items;
  if (hasBreakpoint(path, n)) return items;
  items = [...items, { path: key, line: n, enabled: true, condition: String(condition || "") }];
  notify();
  return items;
}

/** 去掉一个断点。 */
function removeBreakpoint(path, line) {
  const key = norm(path);
  const n = Number(line);
  const next = items.filter((b) => !(b.path === key && b.line === n));
  if (next.length === items.length) return items;
  items = next;
  notify();
  return items;
}

/** 加/去切换（编辑器点左边距用）。 */
export function toggleBreakpoint(path, line) {
  if (hasBreakpoint(path, line)) return removeBreakpoint(path, line);
  return addBreakpoint(path, line);
}

/** 清空（停止调试时用）。 */
export function clearBreakpoints() {
  if (!items.length) return items;
  items = [];
  notify();
  return items;
}

/** 订阅断点变化，返回取消函数。 */
export function onBreakpointsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
