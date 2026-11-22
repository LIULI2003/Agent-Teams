const write = Symbol.for("cosmokit.volatile.write");
function snapshot(value, ancestors = /* @__PURE__ */ new Set()) {
  if (typeof value === "function") throw new TypeError("volatile config cannot contain functions");
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("volatile config cannot contain cycles");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item, ancestors)));
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError("volatile config objects must be plain objects or arrays");
    }
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
  } finally {
    ancestors.delete(value);
  }
}
function createVolatile(value) {
  let current = snapshot(value);
  return Object.freeze({
    get: () => current,
    [write]: (value2) => {
      current = value2;
    }
  });
}
function isVolatile(value) {
  return typeof value === "object" && value !== null && write in value;
}
function volatileEntries(value) {
  const ancestors = /* @__PURE__ */ new Set();
  function visit(value2, path) {
    if (isVolatile(value2)) return [{ path, ref: value2 }];
    if (!value2 || typeof value2 !== "object" || ancestors.has(value2)) return [];
    if (!Array.isArray(value2) && Object.getPrototypeOf(value2) !== Object.prototype && Object.getPrototypeOf(value2) !== null) return [];
    ancestors.add(value2);
    try {
      return Object.entries(value2).flatMap(([key, child]) => visit(child, [...path, key]));
    } finally {
      ancestors.delete(value2);
    }
  }
  return visit(value, []);
}
function updateVolatile(target, source) {
  ;
  target[write](source.get());
}
export {
  createVolatile,
  isVolatile,
  updateVolatile,
  volatileEntries
};
