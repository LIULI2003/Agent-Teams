import { Context as CordisContext } from "../../cordis/lib/index.js";
import { AnonymousEntries, NamedEntries, ScopedLayers } from "./store.js";
const kScope = Symbol("dsh.scope");
const carrierKeys = /* @__PURE__ */ new WeakMap();
const scopeParents = /* @__PURE__ */ new WeakMap();
function linkScopeParent(key, parent) {
  for (let cursor = parent; cursor !== void 0; cursor = scopeParents.get(cursor)) {
    if (cursor === key) throw new Error("dsh-scope: scope parent link would form a cycle");
  }
  scopeParents.set(key, parent);
}
function bindScopeParent(key, parent) {
  if (scopeParents.has(key)) {
    throw new Error("dsh-scope: scope key is already bound to a parent; re-linking requires the binding returned by the original bind");
  }
  linkScopeParent(key, parent);
  return {
    rebind(next) {
      linkScopeParent(key, next);
    }
  };
}
function scopeParentOf(key) {
  return scopeParents.get(key);
}
function scopeChainOf(key) {
  const chain = [];
  for (let cursor = key; cursor !== void 0; cursor = scopeParents.get(cursor)) chain.push(cursor);
  return chain;
}
async function quiesceFiber(fiber) {
  await Promise.resolve(fiber.dispose());
  while (fiber.inertia !== void 0) await fiber.inertia;
}
function scope() {
}
function createScope(ctx, key, options) {
  if (options?.parent !== void 0) bindScopeParent(key, options.parent);
  const fiber = ctx.plugin(scope);
  const scoped = fiber.ctx.extend({ [kScope]: key });
  let disposing;
  return {
    ctx: scoped,
    rawDispose: fiber.dispose,
    dispose: () => disposing ??= quiesceFiber(fiber)
  };
}
function scopeOf(ctx) {
  return ctx[kScope];
}
function scopeTarget(base, key) {
  const baseFilter = base[CordisContext.filter];
  const carrier = {
    [CordisContext.filter](ctx) {
      if (baseFilter !== void 0 && !baseFilter.call(base, ctx)) return false;
      const tag = scopeOf(ctx);
      if (tag === void 0) return true;
      for (let cursor = key; cursor !== void 0; cursor = scopeParents.get(cursor)) {
        if (cursor === tag) return true;
      }
      return false;
    }
  };
  carrierKeys.set(carrier, key);
  return carrier;
}
function isScopeCarrier(value) {
  return typeof value === "object" && value !== null && carrierKeys.has(value);
}
function carrierKeyOf(value) {
  if (!isScopeCarrier(value)) return void 0;
  return carrierKeys.get(value);
}
export {
  AnonymousEntries,
  NamedEntries,
  ScopedLayers,
  bindScopeParent,
  carrierKeyOf,
  createScope,
  isScopeCarrier,
  scopeChainOf,
  scopeOf,
  scopeParentOf,
  scopeTarget
};
