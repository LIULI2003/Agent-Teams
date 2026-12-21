/** 设计方案的轻量预览画板。所有内容都来自结构化 design 对象。 */
import { createContext, useContext, useMemo } from "react";

const METRICS = [
  { label: "活跃任务", value: "24", change: "+8%" },
  { label: "本周交付", value: "12", change: "+18%" },
  { label: "平均时长", value: "3.2d", change: "-11%" },
];

const PreviewContext = createContext({
  hidden: new Set(),
  positions: {},
  order: {},
  editable: false,
});

function Layer({ id, selected, onSelect, children, className = "" }) {
  const context = useContext(PreviewContext);
  if (context.hidden.has(id)) return null;
  const position = context.positions[id] || {};
  const order = context.order[id];
  const startDrag = (event) => {
    if (!context.editable || id === "canvas") return;
    if (event.type === "mousedown" && typeof window !== "undefined" && "PointerEvent" in window) return;
    event.preventDefault();
    context.onDrag?.(id, event);
  };
  return (
    <div
      className={`ud-layer ${className}${selected === id ? " is-selected" : ""}`}
      data-layer={id}
      style={{
        order: Number.isFinite(order) ? order : undefined,
        transform: position.x || position.y
          ? `translate(${position.x || 0}px, ${position.y || 0}px)`
          : undefined,
        zIndex: context.editable && selected === id ? 8 : undefined,
      }}
      onPointerDown={startDrag}
      onMouseDown={startDrag}
      onClick={(event) => {
        event.stopPropagation();
        onSelect?.(id);
      }}
    >
      {children}
    </div>
  );
}

function Brand({ design, compact = false }) {
  return (
    <div className={`ud-brand${compact ? " is-compact" : ""}`}>
      <span className="ud-brand-mark" aria-hidden="true">
        {String(design.title || "N").slice(0, 1).toUpperCase()}
      </span>
      <span>{design.title}</span>
    </div>
  );
}

function MiniChart({ tone = "accent" }) {
  return (
    <div className={`ud-chart ${tone}`} aria-hidden="true">
      <i style={{ height: "42%" }} />
      <i style={{ height: "57%" }} />
      <i style={{ height: "48%" }} />
      <i style={{ height: "72%" }} />
      <i style={{ height: "64%" }} />
      <i style={{ height: "88%" }} />
      <i style={{ height: "78%" }} />
      <i style={{ height: "96%" }} />
    </div>
  );
}

function MetricGrid() {
  return (
    <div className="ud-metrics">
      {METRICS.map((metric) => (
        <div className="ud-metric" key={metric.label}>
          <span>{metric.label}</span>
          <b>{metric.value}</b>
          <em>{metric.change}</em>
        </div>
      ))}
    </div>
  );
}

function ActivityList() {
  return (
    <div className="ud-activity-list">
      {["Qwen 合并了设计令牌", "GLM 完成工作台骨架", "Mira 发起 UI 评审"].map((item, index) => (
        <div className="ud-activity-item" key={item}>
          <span className="ud-avatar" data-tone={index}>{["Q", "G", "M"][index]}</span>
          <span>{item}</span>
          <i>{index + 1}m</i>
        </div>
      ))}
    </div>
  );
}

function TableRows({ rows = [] }) {
  const items = rows.length
    ? rows
    : [
        { title: "首页信息架构", owner: "Qwen", status: "进行中" },
        { title: "组件视觉令牌", owner: "GLM", status: "已完成" },
        { title: "响应式检查", owner: "Mira", status: "待开始" },
      ];
  return (
    <div className="ud-table">
      <div className="ud-table-head">
        <span>任务</span>
        <span>负责人</span>
        <span>状态</span>
      </div>
      {items.map((row) => (
        <div className="ud-table-row" key={row.title}>
          <span>{row.title}</span>
          <span>{row.owner}</span>
          <span className={row.status === "已完成" || row.status === "done" ? "done" : row.status === "进行中" ? "doing" : ""}>{row.status}</span>
        </div>
      ))}
    </div>
  );
}

function WorkspaceLayout({ design, selected, onSelect, reveal }) {
  const navItems = design.navigation?.length
    ? design.navigation.slice(0, 4).map((item) => item.name)
    : ["总览", "任务", "文件", "团队"];
  return (
    <div className="ud-shell ud-workspace">
      <Layer id="sidebar" selected={selected} onSelect={onSelect} className="ud-sidebar">
        <Brand design={design} compact />
        <div className="ud-nav">
          {navItems.map((item, index) => (
            <span className={index === 0 ? "on" : ""} key={item}>
              <i />
              {item}
            </span>
          ))}
        </div>
        <div className="ud-sidebar-foot">
          <span className="ud-avatar">A</span>
          <span>Agent Team</span>
        </div>
      </Layer>
      <div className="ud-workspace-main">
        <Layer id="header" selected={selected} onSelect={onSelect} className="ud-topbar">
          <div>
            <small>{design.eyebrow}</small>
            <b>{design.headline || design.pageName || "团队工作台"}</b>
          </div>
          <span className="ud-top-actions">
            <i />
            <i />
            <span className="ud-button">＋ {design.primaryAction || "新建"}</span>
          </span>
        </Layer>
        {reveal > 0 ? (
          <Layer id="metrics" selected={selected} onSelect={onSelect} className="ud-content-block">
            <MetricGrid />
          </Layer>
        ) : null}
        <div className="ud-main-grid">
          {reveal > 1 ? (
            <Layer id="taskboard" selected={selected} onSelect={onSelect} className="ud-panel ud-task-panel">
              <div className="ud-panel-head">
                <b>正在进行</b>
                <span>查看全部</span>
              </div>
              <div className="ud-search-hint">{design.searchPlaceholder || "搜索标题、成员或状态"}</div>
              <TableRows rows={design.sampleRows} />
            </Layer>
          ) : null}
          {reveal > 2 ? (
            <Layer id="activity" selected={selected} onSelect={onSelect} className="ud-panel ud-activity-panel">
              <div className="ud-panel-head">
                <b>团队动态</b>
                <span>Live</span>
              </div>
              <ActivityList />
            </Layer>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function AnalyticsLayout({ design, selected, onSelect, reveal }) {
  const navItems = design.navigation?.length ? design.navigation.slice(0, 4).map((item) => item.name) : ["Overview", "Projects", "Reports", "Settings"];
  return (
    <div className="ud-shell ud-analytics">
      <Layer id="header" selected={selected} onSelect={onSelect} className="ud-analytics-head">
        <Brand design={design} compact />
        <div className="ud-nav horizontal">
          {navItems.map((item, index) => (
            <span className={index === 0 ? "on" : ""} key={item}>{item}</span>
          ))}
        </div>
        <span className="ud-avatar">A</span>
      </Layer>
      <div className="ud-analytics-body">
        <Layer id="title" selected={selected} onSelect={onSelect} className="ud-page-title">
          <div>
            <small>{design.eyebrow}</small>
            <h3>{design.headline || design.pageName || "把进展变成一眼能懂的信号"}</h3>
            <p>{design.heroBody || "关键指标、趋势和交付明细集中在一张画布里。"}</p>
          </div>
          <span className="ud-button">{design.primaryAction || "导出报告"}</span>
        </Layer>
        {reveal > 0 ? (
          <Layer id="metrics" selected={selected} onSelect={onSelect}>
            <MetricGrid />
          </Layer>
        ) : null}
        <div className="ud-analytics-grid">
          {reveal > 1 ? (
            <Layer id="trend" selected={selected} onSelect={onSelect} className="ud-panel ud-trend-panel">
              <div className="ud-panel-head"><b>交付趋势</b><span>最近 8 周</span></div>
              <MiniChart />
              <div className="ud-axis"><span>W1</span><span>W4</span><span>W8</span></div>
            </Layer>
          ) : null}
          {reveal > 2 ? (
            <Layer id="breakdown" selected={selected} onSelect={onSelect} className="ud-panel ud-donut-panel">
              <div className="ud-panel-head"><b>任务分布</b><span>本周</span></div>
              <div className="ud-donut"><b>68%</b><span>按期完成</span></div>
              <div className="ud-legend"><i /><span>开发</span><i /><span>审查</span><i /><span>验收</span></div>
            </Layer>
          ) : null}
        </div>
        {reveal > 3 ? (
          <Layer id="table" selected={selected} onSelect={onSelect} className="ud-panel">
            <div className="ud-panel-head"><b>最近交付</b><span>全部项目</span></div>
            <TableRows rows={design.sampleRows} />
          </Layer>
        ) : null}
      </div>
    </div>
  );
}

function FocusLayout({ design, selected, onSelect, reveal }) {
  return (
    <div className="ud-shell ud-focus">
      <Layer id="header" selected={selected} onSelect={onSelect} className="ud-focus-head">
        <Brand design={design} compact />
        <span className="ud-live"><i /> 4 个成员正在执行</span>
        <span className="ud-button">{design.primaryAction || "停止全部"}</span>
      </Layer>
      <div className="ud-focus-body">
        <Layer id="timeline" selected={selected} onSelect={onSelect} className="ud-focus-timeline">
          <small>{design.eyebrow}</small>
          <h3>{design.headline || `正在搭建${design.pageName || "工作台"}`}</h3>
          <p>组件骨架、设计令牌和响应式断点同步推进。</p>
          {reveal > 0 ? (
            <div className="ud-build-steps">
              {["建立 AppShell 与路由", "生成导航与状态栏", "接入 KPI 与任务表", "应用视觉令牌", "运行构建验收"].map((step, index) => (
                <span className={index < Math.min(reveal, 5) ? "done" : ""} key={step}>
                  <i>{index < Math.min(reveal, 5) ? "✓" : index + 1}</i>
                  {step}
                </span>
              ))}
            </div>
          ) : null}
        </Layer>
        {reveal > 1 ? (
          <Layer id="workers" selected={selected} onSelect={onSelect} className="ud-panel ud-workers">
            <div className="ud-panel-head"><b>执行成员</b><span>实时</span></div>
            {["Qwen", "GLM", "Mira"].map((name, index) => (
              <div className="ud-worker" key={name}>
                <span className="ud-avatar" data-tone={index}>{name[0]}</span>
                <span><b>{name}</b><small>{["编写页面组件", "整理主题变量", "检查响应式"][index]}</small></span>
                <em>{[62, 84, 43][index]}%</em>
              </div>
            ))}
          </Layer>
        ) : null}
        {reveal > 2 ? (
          <Layer id="output" selected={selected} onSelect={onSelect} className="ud-focus-output">
            <div className="ud-code-lines">
              <span><i>export function</i> AppShell() {"{"}</span>
              <span>  <i>return</i> &lt;Workspace</span>
              <span>    sidebar={"{&lt;Sidebar /&gt;}"}</span>
              <span>    main={"{&lt;TaskBoard /&gt;}"} /&gt;;</span>
              <span>{"}"}</span>
            </div>
          </Layer>
        ) : null}
      </div>
    </div>
  );
}

function CommerceLayout({ design, selected, onSelect, reveal }) {
  return (
    <div className="ud-shell ud-commerce">
      <Layer id="header" selected={selected} onSelect={onSelect} className="ud-commerce-head">
        <Brand design={design} compact />
        <div className="ud-nav horizontal">{["新品", "系列", "故事"].map((item) => <span key={item}>{item}</span>)}</div>
        <span className="ud-cart">购物袋 · 2</span>
      </Layer>
      <div className="ud-commerce-body">
        <Layer id="hero" selected={selected} onSelect={onSelect} className="ud-commerce-hero">
          <div>
            <small>{design.eyebrow}</small>
            <h3>{design.heroTitle || "为日常留一点恰到好处的设计"}</h3>
            <p>{design.heroBody || "精选材料、克制色彩和经得起使用的细节。"}</p>
            <span className="ud-button">{design.primaryAction || "探索本季精选"}</span>
          </div>
          <div className="ud-hero-object"><span /><i /><b /></div>
        </Layer>
        {reveal > 0 ? (
          <Layer id="filters" selected={selected} onSelect={onSelect} className="ud-filters">
            {["全部", "桌面", "随身", "照明"].map((item, index) => <span className={index === 0 ? "on" : ""} key={item}>{item}</span>)}
          </Layer>
        ) : null}
        {reveal > 1 ? (
          <Layer id="products" selected={selected} onSelect={onSelect} className="ud-products">
            {["Orbit Lamp", "Fold Tray", "Mono Case"].map((name, index) => (
              <div className="ud-product" key={name}>
                <div className="ud-product-art" data-variant={index}><span /></div>
                <b>{name}</b>
                <span>¥ {[680, 320, 460][index]}</span>
              </div>
            ))}
          </Layer>
        ) : null}
      </div>
    </div>
  );
}

function AuthLayout({ design, selected, onSelect, reveal }) {
  return (
    <div className="ud-shell ud-auth">
      <Layer id="hero" selected={selected} onSelect={onSelect} className="ud-auth-hero">
        <Brand design={design} />
        <div>
          <small>{design.eyebrow}</small>
          <h3>{design.heroTitle || "让团队把想法更快地变成产品。"}</h3>
          <p>{design.heroBody || "一个共享的工作现场，计划和执行始终看得见。"}</p>
        </div>
        <div className="ud-auth-orb" />
      </Layer>
      {reveal > 0 ? (
        <Layer id="form" selected={selected} onSelect={onSelect} className="ud-auth-panel">
          <small>欢迎回来</small>
          <h3>登录工作空间</h3>
          <span className="ud-field">邮箱<em>you@company.com</em></span>
          <span className="ud-field">密码<em>••••••••</em></span>
          <div className="ud-auth-row"><span>☑ 记住我</span><span>忘记密码？</span></div>
          <span className="ud-button">{design.primaryAction || "继续"}</span>
          <p>还没有账号？创建团队空间</p>
        </Layer>
      ) : null}
    </div>
  );
}

export function DesignPreview({
  design,
  compact = false,
  selectedLayer = "",
  onSelectLayer,
  reveal = 99,
  layout,
  pageTitle,
  pageId = "",
  editable = false,
  onDragLayer,
  layerPositions,
  layerOrder,
}) {
  const pageDesign = useMemo(
    () => ({ ...design, layout: layout || design?.layout, pageName: pageTitle || "" }),
    [design, layout, pageTitle],
  );
  const style = useMemo(() => {
    const token = design?.style || {};
    return {
      "--ud-bg": token.background,
      "--ud-surface": token.surface,
      "--ud-surface-alt": token.surfaceAlt,
      "--ud-text": token.text,
      "--ud-muted": token.muted,
      "--ud-accent": token.accent,
      "--ud-accent-text": token.accentText,
      "--ud-border": token.border,
      "--ud-soft": token.soft,
      "--ud-radius": token.radius,
      "--ud-font": design?.font || token.font || "Inter, system-ui, sans-serif",
    };
  }, [design]);
  if (!design) return null;
  const common = { design, selected: selectedLayer, onSelect: onSelectLayer, reveal };
  const prefix = pageId ? `${pageId}:` : "";
  const hidden = new Set(
    (design.hiddenLayers || [])
      .filter((item) => !pageId || String(item).startsWith(prefix))
      .map((item) => (pageId ? String(item).slice(prefix.length) : String(item))),
  );
  const positions = layerPositions
    || Object.fromEntries(
      (design.layers || [])
        .filter((layer) => layer?.id)
        .map((layer) => [layer.id, { x: Number(layer.x) || 0, y: Number(layer.y) || 0 }]),
    );
  const order = layerOrder
    || Object.fromEntries(
      (design.layers || [])
        .filter((layer) => layer?.id)
        .map((layer, index) => [layer.id, Number.isFinite(layer.order) ? layer.order : index]),
    );
  return (
    <PreviewContext.Provider value={{ hidden, positions, order, editable, onDrag: onDragLayer }}>
      <div
        className={`ud-preview${compact ? " is-compact" : ""}${editable ? " is-editable" : ""}`}
        style={style}
        data-tone={design.tone}
        data-density={design.density || "standard"}
      >
        <div className="ud-preview-window">
          <div className="ud-preview-bar" aria-hidden="true"><i /><i /><i /><span>{pageDesign.title}{pageDesign.pageName ? ` / ${pageDesign.pageName}` : ""}.app</span></div>
          {pageDesign.layout === "analytics" ? <AnalyticsLayout {...common} design={pageDesign} /> : null}
          {pageDesign.layout === "focus" ? <FocusLayout {...common} design={pageDesign} /> : null}
          {pageDesign.layout === "commerce" ? <CommerceLayout {...common} design={pageDesign} /> : null}
          {pageDesign.layout === "auth" ? <AuthLayout {...common} design={pageDesign} /> : null}
          {!["analytics", "focus", "commerce", "auth"].includes(pageDesign.layout) ? <WorkspaceLayout {...common} design={pageDesign} /> : null}
          {(design.duplicatedLayers || []).map((layer) => (
            <Layer
              id={layer.id}
              selected={selectedLayer}
              onSelect={onSelectLayer}
              className="ud-generated-layer"
              key={layer.id}
            >
              <b>{layer.label}</b>
              <span>{layer.kind} · 已复制</span>
            </Layer>
          ))}
        </div>
      </div>
    </PreviewContext.Provider>
  );
}

