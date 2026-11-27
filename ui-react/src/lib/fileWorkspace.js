/** 文件工作台的纯函数：Git 状态、路径树、统一 diff 行号。 */

function normalizePath(path) {
  return String(path || "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
}

export function parseGitStatus(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line || line.startsWith("Error:")) continue;
    const code = line.slice(0, 2);
    let path = line.slice(3).trim();
    if (!path) continue;
    if (path.includes(" -> ")) path = path.split(" -> ").pop().trim();
    const mark = code.replace(/[ ?]/g, "");
    const status =
      code.includes("?")
        ? "added"
        : code.includes("U") || code === "AA" || code === "DD"
          ? "conflict"
          : code.includes("D")
            ? "deleted"
            : code.includes("R")
              ? "renamed"
              : "modified";
    out.push({ path: normalizePath(path), status, code: mark || "M" });
  }
  return out;
}

export function buildPathTree(items) {
  const root = { children: new Map() };
  for (const item of items || []) {
    const path = normalizePath(item?.path || item);
    if (!path) continue;
    const parts = path.split("/").filter(Boolean);
    let cur = root;
    let prefix = "";
    for (let i = 0; i < parts.length; i += 1) {
      const name = parts[i];
      prefix = prefix ? `${prefix}/${name}` : name;
      if (!cur.children.has(name)) {
        cur.children.set(name, { name, path: prefix, dir: i < parts.length - 1, children: new Map() });
      }
      cur = cur.children.get(name);
      if (i === parts.length - 1 && typeof item === "object") {
        cur.status = item.status;
        cur.code = item.code;
      }
    }
  }
  const materialize = (node) => {
    const children = [...node.children.values()];
    for (const child of children) materialize(child);
    node.children = children.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return node;
  };
  return materialize(root).children;
}

export function parseUnifiedDiff(text) {
  const lines = [];
  let oldNo = 0;
  let newNo = 0;
  for (const raw of String(text || "").split(/\r?\n/)) {
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
      }
      lines.push({ type: "hunk", oldNo: "", newNo: "", text: raw });
      continue;
    }
    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("new file mode ") ||
      raw.startsWith("deleted file mode ")
    ) {
      lines.push({ type: "meta", oldNo: "", newNo: "", text: raw });
      continue;
    }
    const mark = raw[0] || " ";
    if (mark === "+") {
      lines.push({ type: "add", oldNo: "", newNo, text: raw.slice(1) });
      newNo += 1;
    } else if (mark === "-") {
      lines.push({ type: "del", oldNo, newNo: "", text: raw.slice(1) });
      oldNo += 1;
    } else if (mark === " ") {
      lines.push({ type: "context", oldNo, newNo, text: raw.slice(1) });
      oldNo += 1;
      newNo += 1;
    } else {
      lines.push({ type: "context", oldNo: "", newNo: "", text: raw });
    }
  }
  return lines;
}

export function statusLabel(status) {
  return status === "added"
    ? "A"
    : status === "deleted"
      ? "D"
      : status === "renamed"
        ? "R"
        : status === "conflict"
          ? "!"
          : "M";
}
