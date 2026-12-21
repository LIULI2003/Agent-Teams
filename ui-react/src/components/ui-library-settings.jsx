/** 设置页里的社区组件画廊：Uiverse 与 DawnUI 两个来源。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { buildUiversePreviewDocument } from "../lib/uiverse.js";
import { buildDawnuiPreviewDocument } from "../lib/dawnui.js";

const CATEGORY_LABELS = Object.freeze({
  Buttons: "按钮",
  Cards: "卡片",
  Inputs: "输入框",
  Forms: "表单",
  loaders: "加载动画",
  "Toggle-switches": "开关",
  Checkboxes: "复选框",
  "Radio-buttons": "单选按钮",
  Tooltips: "提示气泡",
  Notifications: "通知",
  Patterns: "图案",
});

const PAGE_SIZE = 24;
const pageCache = new Map();
const pageRequests = new Map();
const runtimeCache = new Map();
const catalogCache = {};
const catalogRequest = {};

function responseData(response) {
  return response?.data ?? response ?? null;
}

function categoryLabel(category) {
  return CATEGORY_LABELS[category] || category;
}

/** 视觉适配画像：分越高越接近本项目的视觉语言，越低越要整块改写。 */
function fitBadge(item) {
  const fit = Number(item?.profile?.fit);
  if (!Number.isFinite(fit) || fit < 0) return null;
  const notes = Array.isArray(item?.profile?.notes) ? item.profile.notes : [];
  const band = fit >= 80 ? "high" : fit >= 50 ? "mid" : "low";
  return {
    fit,
    band,
    notes,
    title: notes.length ? `适配 ${fit}：${notes.join("、")}` : `适配 ${fit}`,
  };
}

/**
 * 两个来源的差异只有四处：目录命令、分类维度、卡片文案、预览文档。
 * 其余（分页、搜索、缓存、适配度徽标）共用。
 */
const PROVIDERS = [
  {
    key: "uiverse",
    label: "Uiverse",
    heading: "Uiverse 组件",
    intro:
      "这里是 Uiverse Galaxy 官方快照里的真实 HTML/CSS 组件，可以直接预览。"
      + "它是社区参考素材，不是本项目组件：设计方案优先复用项目现有组件，"
      + "只有确实缺控件时才来查，且必须改写成本项目的色板与层级。"
      + "卡片上的「适配 N」按多色、渐变、动画、重投影、外部资源算出，N 越低越要整块改写。",
    catalogCmd: "uiverseCatalog",
    listCmd: "uiverseList",
    searchCmd: "uiverseSearch",
    runtimeCmd: "",
    scopeParam: "category",
    defaultScope: "Buttons",
    scopes: (catalog) =>
      Object.entries(catalog?.categories || {}).map(([id, count]) => ({
        id,
        label: categoryLabel(id),
        count,
      })),
    titleOf: (item) => item?.name || item?.id || "",
    metaOf: (item) =>
      `${categoryLabel(item?.category)} · ${item?.creator || "Uiverse"} · ${item?.license || "MIT"}`,
    previewOf: (item) => buildUiversePreviewDocument(item),
    sandbox: "",
    runtimeKeyOf: () => "",
    sourceOf: (catalog) => ({
      sourceLabel: catalog?.provenance?.sourceLabel || "Uiverse Galaxy 官方快照",
      repository: catalog?.provenance?.repository || "https://github.com/uiverse-io/galaxy",
      license: catalog?.provenance?.license || "MIT",
      version: catalog?.provenance?.version || "",
      fetchedAt: catalog?.provenance?.fetchedAt || "",
      count: Object.keys(catalog?.categories || {}).length,
      countLabel: "个分类",
    }),
    notice: "",
  },
  {
    key: "dawnui",
    label: "DawnUI",
    heading: "DawnUI 组件",
    intro:
      "这里是 DawnUI 官方仓库的固定提交快照：8 个合集、10 种类型，每个组件都是作者的原始代码，"
      + "可以直接预览、也可以直接取走单文件。"
      + "它比 Uiverse 更成体系（一个作者的一套设计语言），但许可只允许非商业用途——"
      + "商业交付（含客户项目）必须先拿到作者许可。适配度照旧按本项目的视觉纪律打分。",
    catalogCmd: "dawnuiCatalog",
    listCmd: "dawnuiList",
    searchCmd: "dawnuiSearch",
    runtimeCmd: "dawnuiRuntime",
    scopeParam: "setId",
    defaultScope: "07",
    scopes: (catalog) =>
      Object.values(catalog?.sets || {}).map((set) => ({
        id: set.setId,
        label: set?.name?.zh || set?.setId,
        count: set?.count,
      })),
    titleOf: (item) => item?.name?.zh || item?.name?.en || item?.id || "",
    metaOf: (item) =>
      `${item?.setName?.zh || item?.setId || ""} · ${item?.typeLabel?.zh || item?.type || ""} · ${item?.license || ""}`,
    previewOf: (item, runtime) => buildDawnuiPreviewDocument(runtime, item),
    sandbox: "allow-scripts",
    runtimeKeyOf: (item) => item?.setId || "",
    sourceOf: (catalog) => ({
      sourceLabel: catalog?.provenance?.sourceLabel || "DawnUI 官方快照",
      repository: catalog?.provenance?.repository || "https://github.com/csuyincs-creator/dawnui",
      license: catalog?.provenance?.license || "PolyForm Noncommercial 1.0.0",
      version: catalog?.provenance?.version || "",
      fetchedAt: catalog?.provenance?.fetchedAt || "",
      count: Object.keys(catalog?.sets || {}).length,
      countLabel: "个合集",
    }),
    notice:
      "许可：PolyForm Noncommercial 1.0.0 —— 仅限非商业用途。"
      + "商业使用（含客户项目、产品、公司网站）须先取得作者许可；"
      + "落到商业交付物里之前请先确认授权。",
  },
];

function providerOf(key) {
  return PROVIDERS.find((entry) => entry.key === key) || PROVIDERS[0];
}

function readCatalog(providerKey) {
  const config = providerOf(providerKey);
  if (catalogCache[providerKey]) return Promise.resolve(catalogCache[providerKey]);
  if (!catalogRequest[providerKey]) {
    catalogRequest[providerKey] = ask(config.catalogCmd, {}, 12_000)
      .then((response) => {
        const data = responseData(response);
        if (!data) throw new Error(response?.error || "组件目录接口未响应");
        catalogCache[providerKey] = data;
        return data;
      })
      .finally(() => {
        catalogRequest[providerKey] = null;
      });
  }
  return catalogRequest[providerKey];
}

function readPage(cacheKey, cmd, payload) {
  if (pageCache.has(cacheKey)) return Promise.resolve(pageCache.get(cacheKey));
  if (!pageRequests.has(cacheKey)) {
    pageRequests.set(
      cacheKey,
      ask(cmd, payload, 16_000)
        .then((response) => {
          const data = responseData(response);
          if (!data) throw new Error(response?.error || "组件接口未响应");
          if (pageCache.size >= 32) pageCache.delete(pageCache.keys().next().value);
          pageCache.set(cacheKey, data);
          return data;
        })
        .finally(() => pageRequests.delete(cacheKey)),
    );
  }
  return pageRequests.get(cacheKey);
}

/** 合集运行时（core.js + 样式 + 脚本）：同一个合集只取一次。 */
function readRuntime(providerKey, scopeId) {
  const config = providerOf(providerKey);
  if (!config.runtimeCmd || !scopeId) return Promise.resolve(null);
  const key = `${providerKey}:${scopeId}`;
  if (runtimeCache.has(key)) return Promise.resolve(runtimeCache.get(key));
  return ask(config.runtimeCmd, { setId: scopeId }, 20_000)
    .then((response) => {
      const data = responseData(response);
      if (!data) throw new Error(response?.error || "组件运行时未响应");
      runtimeCache.set(key, data);
      return data;
    })
    .catch(() => null);
}

function clearUiverseCache() {
  for (const key of Object.keys(catalogCache)) delete catalogCache[key];
  for (const key of Object.keys(catalogRequest)) delete catalogRequest[key];
  pageCache.clear();
  pageRequests.clear();
  runtimeCache.clear();
}

export function UiLibrarySettings() {
  const [catalog, setCatalog] = useState(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [provider, setProvider] = useState("uiverse");
  const [scope, setScope] = useState("Buttons");
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [runtimes, setRuntimes] = useState({});
  const requestSeq = useRef(0);

  const config = providerOf(provider);

  useEffect(() => {
    let alive = true;
    setCatalogLoading(true);
    setCatalogError("");
    readCatalog(provider)
      .then((data) => {
        if (!alive || !data) return;
        setCatalog(data);
      })
      .catch((cause) => {
        if (!alive) return;
        setCatalogError(
          `组件服务未加载：${String(cause?.message || "后端没有响应")}。请重启应用后再试。`,
        );
      })
      .finally(() => {
        if (alive) setCatalogLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [provider, reloadKey]);

  const scopes = useMemo(() => config.scopes(catalog || {}), [config, catalog]);
  const metadata = config.sourceOf(catalog || {});

  const loadPage = async (nextOffset, append) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError("");
    try {
      const searching = Boolean(activeQuery);
      const cmd = searching ? config.searchCmd : config.listCmd;
      const payload = searching
        ? { query: activeQuery, [config.scopeParam]: scope, offset: nextOffset, limit: PAGE_SIZE }
        : { [config.scopeParam]: scope, offset: nextOffset, limit: PAGE_SIZE };
      const cacheKey = `${config.key}:${cmd}:${scope}:${activeQuery}:${nextOffset}:${PAGE_SIZE}`;
      const data = await readPage(cacheKey, cmd, payload);
      if (seq !== requestSeq.current) return;
      if (!data) throw new Error("no-response");
      const nextItems = Array.isArray(data.items) ? data.items : [];
      setItems((current) => (append ? [...current, ...nextItems] : nextItems));
      setTotal(Number(data.total) || 0);
      if (config.runtimeCmd) {
        const needed = [...new Set(nextItems.map((item) => config.runtimeKeyOf(item)).filter(Boolean))];
        const loaded = await Promise.all(needed.map((id) => readRuntime(config.key, id)));
        if (seq !== requestSeq.current) return;
        const map = {};
        needed.forEach((id, index) => {
          if (loaded[index]) map[id] = loaded[index];
        });
        setRuntimes((current) => ({ ...current, ...map }));
      }
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setError(`组件读取失败：${String(cause?.message || "后端没有响应")}`);
      if (!append) {
        setItems([]);
        setTotal(0);
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadPage(0, false);
    // provider / scope / activeQuery 变化时只取第一页；函数本身不参与依赖，避免重复请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, scope, activeQuery, reloadKey]);

  const retry = () => {
    clearUiverseCache();
    setItems([]);
    setTotal(0);
    setError("");
    setReloadKey((current) => current + 1);
  };

  const canLoadMore = items.length < total;
  const visibleError = catalogError || error;
  const canRestartApp = typeof window !== "undefined"
    && Boolean(window.agentTeams?.app?.restart);

  return (
    <section className="set-ui-libraries" data-ui-library-provider={config.key}>
      <div className="set-ui-hero">
        <div>
          <h4>{config.heading}</h4>
          <p>{config.intro}</p>
        </div>
        <span><b>{catalog?.total ?? "…"}</b> 个真实组件</span>
      </div>

      <div className="set-ui-categories" role="tablist" aria-label="组件来源">
        {PROVIDERS.map((entry) => (
          <button
            type="button"
            role="tab"
            aria-selected={config.key === entry.key}
            className={config.key === entry.key ? "on" : ""}
            onClick={() => {
              if (entry.key === provider) return;
              setProvider(entry.key);
              setScope(entry.defaultScope);
              setItems([]);
              setTotal(0);
              setActiveQuery("");
              setQuery("");
            }}
            key={entry.key}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div className="set-ui-source" data-uiverse-provenance>
        <b>{metadata.sourceLabel}</b>
        <span>{metadata.count} {metadata.countLabel}</span>
        <a href={metadata.repository} target="_blank" rel="noreferrer">
          {config.key === "dawnui" ? "GitHub" : "Galaxy"}
        </a>
        <code>{metadata.license} · v{metadata.version || "loading"}</code>
        {metadata.fetchedAt ? (
          <small>拉取于 {new Date(metadata.fetchedAt).toLocaleString()}</small>
        ) : null}
      </div>

      {config.notice ? <p className="set-ui-license">{config.notice}</p> : null}

      <form
        className="set-ui-search"
        onSubmit={(event) => {
          event.preventDefault();
          setActiveQuery(query.trim());
        }}
      >
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索组件用途，例如 primary button、loading、login card"
          aria-label="搜索组件"
        />
        <button type="submit">搜索</button>
        {activeQuery || query ? (
          <button
            type="button"
            className="is-quiet"
            onClick={() => {
              setQuery("");
              setActiveQuery("");
            }}
          >
            清除
          </button>
        ) : null}
      </form>

      <div className="set-ui-categories" role="tablist" aria-label={`${config.label} 分类`}>
        {scopes.map((entry) => (
          <button
            type="button"
            role="tab"
            aria-selected={scope === entry.id}
            className={scope === entry.id ? "on" : ""}
            onClick={() => setScope(entry.id)}
            key={entry.id}
          >
            {entry.label}{entry.count == null ? null : <small>{entry.count}</small>}
          </button>
        ))}
      </div>

      <div className="set-ui-gallery-head">
        <b>
          {activeQuery
            ? `“${activeQuery}” 的组件`
            : `${scopes.find((entry) => entry.id === scope)?.label || config.label}组件`}
        </b>
        <span>已显示 {items.length} / {total || "…"}</span>
      </div>

      <div className="set-ui-component-grid" aria-busy={loading || catalogLoading}>
        {items.map((item) => {
          const badge = fitBadge(item);
          const runtime = config.runtimeKeyOf(item) ? runtimes[config.runtimeKeyOf(item)] : null;
          return (
            <article
              className="set-ui-component-card"
              data-uiverse-component-id={item.id}
              key={item.id}
            >
              <div className="set-ui-component-preview">
                {config.runtimeCmd && !runtime ? (
                  <p className="set-ui-empty">正在准备组件运行时…</p>
                ) : (
                  <iframe
                    title={`${config.titleOf(item)} 真实组件预览`}
                    loading="lazy"
                    sandbox={config.sandbox}
                    referrerPolicy="no-referrer"
                    srcDoc={config.previewOf(item, runtime)}
                  />
                )}
              </div>
              <div className="set-ui-component-meta">
                <div>
                  <b title={config.titleOf(item)}>{config.titleOf(item)}</b>
                  <span>{config.metaOf(item)}</span>
                  {badge && badge.notes.length ? (
                    <small className="set-ui-fit-note">{badge.notes.join(" · ")}</small>
                  ) : null}
                </div>
                <span className="set-ui-meta-side">
                  {badge ? (
                    <span className="set-ui-fit" data-fit={badge.band} title={badge.title}>
                      适配 {badge.fit}
                    </span>
                  ) : null}
                  <span className="set-ui-readonly">仅参考</span>
                </span>
              </div>
            </article>
          );
        })}
        {(loading || catalogLoading) && !items.length ? (
          <p className="set-ui-empty">正在连接组件服务并读取真实组件…</p>
        ) : null}
        {!loading && !catalogLoading && !items.length && !visibleError ? (
          <p className="set-ui-empty">这个分类或关键词下没有组件。</p>
        ) : null}
        {visibleError ? (
          <div className="set-ui-empty is-error">
            <p>{visibleError}</p>
            <div className="set-ui-error-actions">
              <button type="button" onClick={retry}>重新读取</button>
              {canRestartApp ? (
                <button type="button" onClick={() => window.agentTeams.app.restart()}>重启应用</button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {canLoadMore ? (
        <button
          type="button"
          className="set-ui-load-more"
          disabled={loading}
          onClick={() => loadPage(items.length, true)}
        >
          {loading ? "读取中…" : `再显示 ${Math.min(PAGE_SIZE, total - items.length)} 个`}
        </button>
      ) : null}
    </section>
  );
}
