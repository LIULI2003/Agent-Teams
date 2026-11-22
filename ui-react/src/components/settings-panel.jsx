/**
 * 设置面板（2026-11-22 从 main.jsx 抽出，原 1367-2154 行）
 *
 * 主题 / 模型 / 权限 / 工作区等全局设置。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { applyTheme } from "../lib/theme.js";
import { findProvider, modelsOf, normalizeBase } from "../providers.js";
import { MenuSelect } from "./menu-select.jsx";
import { AgentPanel } from "./agent-panel.jsx";

export function SettingsPanel({ onClose, from }) {
  const [cfg, setCfg] = useState(null);
  const [msg, setMsg] = useState("");
  const [engine, setEngine] = useState("claw");
  const [probe, setProbe] = useState(null);
  const [lic, setLic] = useState(null);
  const [licText, setLicText] = useState(""); // 授权导入：粘贴的 .lic 内容
  const [rag, setRag] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState("");
  const [sec, setSec] = useState("appearance"); // 分栏设置：当前分类页

  // FLIP 展开：从「设置」按钮原位矩形向弹窗矩形生长，缩回互为逆过程（与概览同款动效）
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);

  useEffect(() => {
    // ★ 2026-11-22 修展开动画不动
    //
    //   原写法：双 requestAnimationFrame 里 setOpen(true)，**cleanup 里把两个
    //   rAF 都取消了**。组件快速重挂载时（首次 mount 的 cleanup 紧跟第二次 mount）
    //   会把还没触发的 rAF 取消掉 —— 面板就永远停在静默态：
    //   卡缩到按钮大小、半透明 + 16px 磨砂一直生效，
    //   看起来就是"动画不动、背景虚化糊成一片"。
    //
    //   改法：保留双 rAF（需要它让静默态先 paint 一帧，否则没有过渡起点，
    //   420ms 的 transform transition 不会播），但 **cleanup 不再取消 rAF**。
    //   setOpen(true) 是幂等的：重挂载后多跑一次也只是再设一次 true。
    if (cardRef.current) void cardRef.current.offsetWidth; // 强制静默态提交
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setOpen(true));
    });
    const onKey = (e) => e.key === "Escape" && beginClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) {
      onClose();
      return;
    }
    setClosing(true);
    setOpen(false);
    setTimeout(onClose, 460); // 等缩回动画播完再卸载（420ms + 余量）
  }, [from, onClose]);
  const [clawOut, setClawOut] = useState("");
  // v46.0
  const [perm, setPerm] = useState("workspace-write");
  const [memList, setMemList] = useState([]);
  const [memText, setMemText] = useState("");
  const [kbCard, setKbCard] = useState("");
  const [kbDocs, setKbDocs] = useState([]);
  const [kbText, setKbText] = useState("");
  const [kbName, setKbName] = useState("");
  const [backs, setBacks] = useState([]);
  const [doctorOut, setDoctorOut] = useState("");
  const [mods, setMods] = useState(null);   // v47：模块状态
  const [plugs, setPlugs] = useState(null);  // v47：插件
  const [provList, setProvList] = useState([]);
  const [balMap, setBalMap] = useState({});
  const [usage, setUsage] = useState(null);
  // 用量 自动加载（2026-11-07）：以前要手点「刷新」，进来一片空白像没实现
  useEffect(() => {
    if (sec !== "usage" || usage) return;
    let alive = true;
    (async () => {
      try {
        const r = await ask("usageReport");
        if (alive) setUsage(r?.data || null);
      } catch {
        /* 拿不到就保持空态 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [sec, usage]); // usage 自动加载
  const [dataMsg, setDataMsg] = useState("");
  const [mcpRaw, setMcpRaw] = useState("[]");
  const [mcpProbe, setMcpProbe] = useState([]);
  const [mcpMsg, setMcpMsg] = useState("");
  const [mcpTools, setMcpTools] = useState({});
  const [hooksMsg, setHooksMsg] = useState("");

  useEffect(() => {
    ask("settings").then((r) => {
      if (!r?.data) return;
      setCfg(r.data);
      applyTheme(r.data.theme || "system");
    });
    ask("engine").then((r) => r?.data && setEngine(r.data.engine));
    ask("license").then((r) => r?.data && setLic(r.data));
    ask("clawProbe").then((r) => r?.data && setProbe(r.data));
    ask("ragStats").then((r) => r?.data && setRag(r.data.stats || ""));
    ask("groupPerm").then((r) => r?.data?.mode && setPerm(r.data.mode));
    ask("memories", { query: "" }).then((r) => r?.data && setMemList(r.data.items || []));
    ask("backupList").then((r) => r?.data && setBacks(r.data.items || []));
    ask("modules").then((r) => r?.data && setMods(r.data));
    ask("plugins").then((r) => r?.data && setPlugs(r.data));
    ask("providerInventory").then((r) => r?.data && setProvList(r.data.items || []));
    ask("usageReport").then((r) => r?.data && setUsage(r.data));
    ask("mcp").then((r) => {
      if (r?.data) { setMcpRaw(r.data.raw || "[]"); setMcpProbe(r.data.probe || []); }
    });
  }, []);

  const save = async (key, value) => {
    await ask("save", { key, value: String(value) });
    setCfg((c) => (c ? { ...c, [key]: value } : c));
    flash("已保存");
    if (key === "theme") applyTheme(String(value));
  };

  const flash = (t) => {
    setMsg(t);
    setTimeout(() => setMsg(""), 1600);
  };

  const setPermission = async (mode) => {
    const r = await ask("groupPerm", { mode });
    if (r?.data?.mode) setPerm(r.data.mode);
    flash("权限模式：" + (r?.data?.mode || mode));
  };

  // 授权导入：粘贴 .lic / .json 全文 → 后端校验入库，成功后刷新授权状态
  const importLicense = async () => {
    const raw = licText.trim();
    if (!raw) { flash("把授权文件内容粘贴进来"); return; }
    const r = await ask("importLicense", { json: raw });
    const d = r?.data || {};
    if (d.ok) {
      setLicText("");
      flash(`授权成功：${d.customer}（${d.edition}）`);
      ask("license").then((x) => x?.data && setLic(x.data));
    } else {
      flash("导入失败：" + (d.error || "文件无效"));
    }
  };

  const copyMachine = async () => {
    try {
      await navigator.clipboard.writeText(lic?.machine || "");
      flash("机器码已复制");
    } catch {
      flash("复制失败，请手动选中复制");
    }
  };

  const loadMemories = async (q = "") => {
    const r = await ask("memories", { query: q });
    setMemList(r?.data?.items || []);
  };

  const addMemory = async () => {
    const text = memText.trim();
    if (!text) return;
    await ask("memoryAdd", { kind: "fact", key: "manual", content: text });
    setMemText("");
    await loadMemories();
    flash("已记住");
  };

  const clearMemories = async () => {
    if (!(await appConfirm("清空全部长期记忆？不可恢复"))) return;
    await ask("memoryClear");
    await loadMemories();
    flash("记忆已清空");
  };

  const loadKb = async (cardId) => {
    setKbCard(cardId);
    if (!cardId) { setKbDocs([]); return; }
    const r = await ask("kdocs", { cardId });
    setKbDocs(r?.data?.items || []);
  };

  const ingestKb = async () => {
    const text = kbText.trim();
    if (!kbCard) { flash("先选一张身份卡"); return; }
    if (!text) { flash("粘贴文档内容"); return; }
    const r = await ask("kIngest", { cardId: kbCard, name: kbName || "手写文档", text });
    if (r?.data?.ok) { setKbText(""); setKbName(""); await loadKb(kbCard); flash("已入库 " + r.data.chunks + " 段"); }
    else flash("入库失败");
  };

  const delKb = async (docId) => {
    await ask("kDelete", { docId });
    await loadKb(kbCard);
  };

  const clearKb = async () => {
    if (!kbCard) return;
    if (!(await appConfirm("清空这张身份卡的知识库？"))) return;
    await ask("kClear", { cardId: kbCard });
    await loadKb(kbCard);
    flash("已清空");
  };

  const runDoctor = async () => {
    setDoctorOut("诊断中…");
    const r = await ask("doctor");
    setDoctorOut(r?.data?.output || "（没有输出）");
  };

  const doBackup = async () => {
    const r = await ask("backupNow");
    if (r?.data?.ok) {
      setBacks((await ask("backupList"))?.data?.items || []);
      flash("已备份：" + String(r.data.path).split("\\").pop());
    } else flash("备份失败");
  };

  const switchEngine = async (name) => {
    const r = await ask("engine", { useLocal: name === "local" });
    setEngine(r?.data?.engine || name);
    flash(name === "claw" ? "已切到 claw 引擎" : "已切回本地客户端");
  };

  const doIngest = async () => {
    setBusy("ingest");
    const r = await ask("ragIngest", {});
    setBusy("");
    setRag(r?.data?.output || "（无输出）");
    flash(r?.data?.ok ? "索引完成" : "索引失败");
  };

  const doQuery = async () => {
    if (!q.trim()) return;
    setBusy("query");
    const r = await ask("ragQuery", { query: q.trim(), topK: Number(cfg?.rag_topk) || 5 });
    setBusy("");
    setHits(r?.data?.hits || []);
  };

  const reveal = (target) => {
    if (window.agentTeams?.fs?.reveal && target) window.agentTeams.fs.reveal(target);
  };

  // FLIP 几何：布局一次到位（固定最终矩形），动画全靠 GPU 合成 transform——
  // 静默态把整卡压缩回按钮矩形（origin 左下角，与概览一致），展开即向右上长大，缩回互为逆过程
  let style;
  let startT = "none";
  if (from) {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const w = Math.min(880, vw * 0.94);
    const h = Math.min(760, vh * 0.92);
    const left = Math.max(12, (vw - w) / 2);
    const top = Math.max(12, (vh - h) / 2);
    style = { left, top, width: w, height: h };
    startT = `translate(${from.left - left}px, ${from.top + from.height - (top + h)}px) scale(${from.width / w}, ${from.height / h})`;
    // 圆角补偿：静默态压扁后要正好渲染出按钮的 12px 圆角；展开态与外层框架大卡（r-lg）一致
    style.borderRadius = open
      ? "var(--r-lg)"
      : `${(12 / (from.width / w)).toFixed(2)}px / ${(12 / (from.height / h)).toFixed(2)}px`;
  }

  return (
    <div className={"ov-mask set-mask" + (open ? " open" : "") + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"ov-card set-card" + (open ? " open" : "")}
        style={{ ...style, transform: open ? "none" : startT, transformOrigin: "left bottom" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 静默态镜像层：与齿轮按钮外观一致，实现按钮原地长大的无感顶替 */}
        <span className="ov-ghost" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M8 1.6v1.9M8 12.5v1.9M1.6 8h1.9M12.5 8h1.9M3.5 3.5l1.35 1.35M11.15 11.15l1.35 1.35M12.5 3.5l-1.35 1.35M4.85 11.15 3.5 12.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </span>

        <header className="sheet-head">
          <span>设置</span>
          <button className="x" onClick={beginClose}>✕</button>
        </header>

        {!cfg ? (
          <div className="empty">读取中…</div>
        ) : (
          <div className="sheet-body set-split">
            {/* 分栏式设置：左侧分类导航 + 右侧内容页 */}
            <nav className="set-nav">
              {[
                ["appearance", "外观"],
                ["engine", "扩展"],
                ["providers", "供应商"],
                ["models", "模型"],
                ["usage", "用量"],
                ["data", "数据"],
                ["privacy", "权限"],
                ["knowledge", "知识"],
                ["about", "关于"],
              ].map(([id, label]) => (
                <button key={id} className={"set-nav-item" + (sec === id ? " on" : "")} onClick={() => setSec(id)}>
                  {label}
                </button>
              ))}
            </nav>
            <div className="set-page">
            {sec === "appearance" && (
            <section>
              <h4>外观</h4>
              <label className="row">
                <span>主题</span>
                <MenuSelect
                  value={cfg.theme || "system"}
                  options={[
                    { value: "light", label: "浅色" },
                    { value: "dark", label: "深色" },
                    { value: "system", label: "跟随系统" },
                  ]}
                  onChange={(v) => {
                    applyTheme(v);
                    save("theme", v);
                  }}
                />
              </label>
            </section>
            )}

            {sec === "engine" && (
            <>
            <section>
              {/* 引擎选择器 / claw 就绪状态 / 模块状态列表已移除（2026-11-08）
                  原因：claw 是早期 Rust 引擎，包里根本没有 claw.exe；
                  真正跑的是 inproc（DSH 引擎），这些条目只会误导。
                  下面只保留真正有效的两块：MCP 服务器 + 插件。 */}
              <h4>MCP 服务器</h4>
              <textarea
                className="prompt-area"
                style={{ minHeight: 84, fontFamily: "Consolas, monospace", fontSize: 12 }}
                value={mcpRaw}
                onChange={(e) => setMcpRaw(e.target.value)}
                placeholder={'[{"name":"filesystem","command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}]'}
              />
              <div className="row">
                <button className="send tiny" onClick={async () => {
                  const r = await ask("saveMcp", { raw: mcpRaw });
                  if (!r?.data?.ok) { setMcpMsg(r?.data?.error || "保存失败"); return; }
                  const p = await ask("mcp");
                  if (p?.data) { setMcpProbe(p.data.probe || []); setMcpRaw(p.data.raw || mcpRaw); }
                  const m = await ask("modules");
                  if (m?.data) setMods(m.data);
                  setMcpMsg("已保存");
                  setTimeout(() => setMcpMsg(""), 2000);
                }}>
                  保存 MCP
                </button>
                <span className="hint" style={{ flex: 1 }}>{mcpMsg || "格式：数组，每项 {name, command, args}"}</span>
              </div>
              <div className="memo-list">
                {mcpProbe.map((s) => (
                  <div key={s.name + s.command}>
                    <div className="memo">
                      <span className={"mod-dot" + (s.found ? " on" : "")} />
                      <span style={{ flex: 1 }}>{s.name || "(未命名)"} → {s.command}</span>
                      <button className="send ghost tiny" onClick={async () => {
                        setMcpMsg("握手中…");
                        const r = await ask("mcpTools", { name: s.name });
                        if (r?.data?.ok) {
                          setMcpTools((prev) => ({ ...prev, [s.name]: r.data.tools || [] }));
                          setMcpMsg(`${s.name}: ${r.data.count} 个工具`);
                        } else {
                          setMcpMsg(r?.data?.error || "握手失败");
                        }
                        setTimeout(() => setMcpMsg(""), 3000);
                      }}>
                        列出工具
                      </button>
                    </div>
                    {(mcpTools[s.name] || []).length ? (
                      <div className="memo-list" style={{ marginLeft: 16 }}>
                        {mcpTools[s.name].map((t) => (
                          <div className="memo" key={t.name}>
                            <span style={{ flex: 1 }}>{t.name}</span>
                            <span className="hint">{(t.description || "").slice(0, 40)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
                {!mcpProbe.length && <p className="hint">还没有配置 MCP 服务器</p>}
              </div>
            </section>


            <section>
              <h4>插件</h4>
              <div className="row">
                <button className="send ghost tiny" onClick={async () => {
                  const r = await ask("plugins");
                  if (r?.data) setPlugs(r.data);
                  flash("已重新扫描");
                }}>
                  重新扫描
                </button>
                <span className="hint" style={{ flex: 1 }}>
                  放插件到这个目录：{plugs?.dir || "data\\plugins"}
                </span>
              </div>
              <div className="memo-list">
                {(plugs?.items || []).map((p) => (
                  <div className="memo" key={p.path}>
                    <span style={{ flex: 1 }}>
                      {p.name} {p.version ? "v" + p.version : ""} · {p.tools} 个工具
                    </span>
                    <span className="hint">{p.valid ? "manifest 正常" : "manifest 解析失败"}</span>
                  </div>
                ))}
                {plugs && !(plugs.items || []).length && (
                  <p className="hint">
                    还没有插件。新建 <code>data\plugins\我的插件\.claw-plugin\plugin.json</code>，
                    里面写 {"{"}"name":"我的插件","version":"1.0.0","tools":[]{"}"} 再点「重新扫描」。
                  </p>
                )}
              </div>
            </section>


            <section>
              <h4>引擎诊断</h4>
              <div className="row">
                <button className="send ghost tiny" onClick={async () => {
                  const r = await ask("clawStatus");
                  setClawOut(r?.data?.output || "（没有输出）");
                }}>
                  查看引擎状态
                </button>
                <span className="hint" style={{ flex: 1 }}>
                  引擎即本应用的底层（claw）：模型、权限、工作区、沙箱
                </span>
              </div>
              {clawOut ? <pre className="claw-out" style={{ maxHeight: 180 }}>{clawOut}</pre> : null}
              <div className="row">
                <button className="send ghost tiny" onClick={runDoctor}>跑 claw doctor</button>
                <span className="hint" style={{ flex: 1 }}>auth / config / MCP / 沙箱 诊断</span>
              </div>
              {doctorOut ? <pre className="claw-out" style={{ maxHeight: 220 }}>{doctorOut}</pre> : null}
            </section>
            </>
            )}

            {sec === "providers" && (
            <section>
              <h4>供应商与模型</h4>
              <p className="hint">按接入地址聚合。点「测连通」打一次最小请求；点「查余额」只在厂商有公开接口时才返回。</p>
              <div className="memo-list">
                {(provList || []).map((p) => (
                  <div className="memo" key={p.baseUrl} style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <b style={{ flex: 1 }}>{p.label}</b>
                      <span className="hint">{p.agents} 个 AI · {p.hasKey ? "已配 Key" : "缺 Key"}</span>
                    </div>
                    <div className="hint" style={{ wordBreak: "break-all" }}>{p.baseUrl}</div>
                    <div className="hint">{(p.models || []).map((m) => `${m.name}(${m.model || "默认"})`).join("、")}</div>
                    <div className="row">
                      <button
                        className="send ghost tiny"
                        onClick={async () => {
                          const r = await ask("providerBalance", { baseUrl: p.baseUrl });
                          const d = r?.data || {};
                          setBalMap((m) => ({ ...m, [p.baseUrl]: d.ok ? `余额 ${d.balance} ${d.currency || ""}` : d.note || "查不到" }));
                        }}
                      >
                        查余额
                      </button>
                      <span className="hint" style={{ flex: 1 }}>{balMap[p.baseUrl] || ""}</span>
                    </div>
                  </div>
                ))}
                {!(provList || []).length && <p className="hint">还没有配置任何 AI</p>}
              </div>
            </section>
            )}

            {sec === "models" && (
              /* 模型：把原来「编辑 AI」那个面板搬进设置里（2026-11-07）
                 以前它是个独立弹层，用户点侧栏的「编辑」才看到；
                 现在设置里有独立一页，改完直接保存。 */
              <div className="set-embed">
                <AgentPanel onClose={() => {}} embedded />
              </div>
            )}

            {sec === "usage" && (
            <section>
              <h4>Token 用量与成本</h4>
              <div className="row">
                <button
                  className="send tiny"
                  onClick={async () => {
                    const r = await ask("usageReport");
                    setUsage(r?.data || null);
                  }}
                >
                  刷新
                </button>
                <span className="hint" style={{ flex: 1 }}>数据来自 token_usage（按 会话·成员·天 记录）</span>
              </div>
              {usage ? (
                <div className="memo-list">
                  <div className="memo"><span style={{ flex: 1 }}>今天</span><span className="hint">入 {usage.today?.tin || 0} · 出 {usage.today?.tout || 0} · {usage.today?.req || 0} 次</span></div>
                  <div className="memo"><span style={{ flex: 1 }}>最近 7 天</span><span className="hint">入 {usage.week?.tin || 0} · 出 {usage.week?.tout || 0} · {usage.week?.req || 0} 次</span></div>
                  <div className="memo"><span style={{ flex: 1 }}>累计</span><span className="hint">入 {usage.total?.tin || 0} · 出 {usage.total?.tout || 0} · {usage.total?.req || 0} 次</span></div>
                  {(usage.byAgent || []).map((a) => (
                    <div className="memo" key={"a" + a.agent}>
                      <span style={{ flex: 1 }}>{a.agent}</span>
                      <span className="hint">入 {a.tin} · 出 {a.tout} · {a.req} 次</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">点「刷新」加载用量</p>
              )}
            </section>
            )}


            {sec === "data" && (
            <section>
              <h4>数据备份</h4>
              <div className="row">
                <button className="send tiny" onClick={doBackup}>立即备份</button>
                <span className="hint" style={{ flex: 1 }}>把 data 目录打成 zip（会话/身份卡/知识库/设置）</span>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button
                  className="send ghost tiny"
                  onClick={async () => {
                    const r = await ask("exportDiagnostics");
                    setDataMsg(r?.data?.ok ? "诊断包已导出：" + r.data.path : r?.data?.error || "导出失败");
                  }}
                >
                  导出诊断包
                </button>
                <span className="hint" style={{ flex: 1 }}>日志 + 脱敏配置 + 版本，出错时发给我</span>
              </div>
              {dataMsg ? <p className="hint">{dataMsg}</p> : null}
              <div className="memo-list">
                {backs.slice(0, 8).map((b) => (
                  <div className="memo" key={b.name}>
                    <span style={{ flex: 1 }}>{b.name}</span>
                    <span className="hint" style={{ marginRight: 8 }}>{b.time}</span>
                    <button
                      className="send ghost tiny"
                      onClick={async () => {
                        if (!window.confirm("恢复会用这个备份覆盖当前数据，且会先自动存一份当前状态。继续？")) return;
                        const r = await ask("backupRestore", { name: b.name });
                        setDataMsg(r?.data?.ok ? "已恢复，请重启应用" : r?.data?.error || "恢复失败");
                      }}
                    >
                      恢复
                    </button>
                  </div>
                ))}
                {!backs.length && <p className="hint">还没有备份</p>}
              </div>
            </section>
            )}

            {sec === "privacy" && (
            <section>
              <h4>当前会话权限</h4>
              <label className="row">
                <span>权限模式</span>
                <select value={perm} onChange={(e) => setPermission(e.target.value)}>
                  <option value="read-only">只读（不许写文件、不许跑命令）</option>
                  <option value="workspace-write">工作区可写（推荐）</option>
                  <option value="danger-full-access">完全权限（不弹批准，谨慎）</option>
                </select>
              </label>
              <p className="hint">
                这个模式会作为 --permission-mode 交给引擎；只读模式下只开放 read_file / glob_search / grep_search。
              </p>
            </section>
            )}

            {sec === "knowledge" && (
            <>
            <section>
              <h4>长期记忆（{memList.length}）</h4>
              <div className="row">
                <input
                  type="text"
                  placeholder="手动记一条，例如：本项目后端用 .NET 8"
                  value={memText}
                  onChange={(e) => setMemText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addMemory()}
                />
                <button className="send ghost tiny" onClick={addMemory}>记下</button>
                <button className="send ghost tiny" onClick={clearMemories}>清空</button>
              </div>
              <div className="memo-list">
                {memList.slice(0, 20).map((m, i) => (
                  <div className="memo" key={i}>{m.content}</div>
                ))}
                {!memList.length && <p className="hint">还没有记忆（对话后会自动抽取，也可以手动记）</p>}
              </div>
            </section>

            {/* 身份卡知识库已下线（2026-11-09 去身份卡）：角色用「项目技能 + 负责人派活」，
               知识库功能合并到下面的「知识库」节。保留代码块，需要时放开即可。 */}
            {false ? (
            <section>
              <h4>身份卡知识库</h4>
              <label className="row">
                <span>身份卡</span>
                <select value={kbCard} onChange={(e) => loadKb(e.target.value)}>
                  <option value="">（选择一张卡）</option>
                  {(cfg.identity_cards || []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              {kbCard ? (
                <>
                  <div className="row">
                    <input
                      type="text"
                      placeholder="文档名（可选）"
                      value={kbName}
                      onChange={(e) => setKbName(e.target.value)}
                    />
                    <button className="send ghost tiny" onClick={clearKb}>清空这张卡</button>
                  </div>
                  <textarea
                    className="prompt-area"
                    style={{ minHeight: 70 }}
                    placeholder="把文档内容粘进来，点「入库」→ 分块 + 向量化，之后提问会检索到这里"
                    value={kbText}
                    onChange={(e) => setKbText(e.target.value)}
                  />
                  <div className="row">
                    <button className="send tiny" onClick={ingestKb}>入库</button>
                    <span className="hint">已有 {kbDocs.length} 份文档</span>
                  </div>
                  <div className="memo-list">
                    {kbDocs.map((d) => (
                      <div className="memo" key={d.id}>
                        <span style={{ flex: 1 }}>{d.name} · {d.chunks} 段</span>
                        <button className="send ghost tiny" onClick={() => delKb(d.id)}>删除</button>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="hint">先选一张身份卡，再往它的知识库里放文档</p>
              )}
            </section>
            ) : null}

            <section>
              <h4>知识库（他的 claw-rag-service）</h4>
              <label className="row">
                <span>启用检索</span>
                <input
                  type="checkbox"
                  checked={cfg.rag_enabled === "1" || cfg.rag_enabled === true}
                  onChange={(e) => save("rag_enabled", e.target.checked ? "1" : "0")}
                />
              </label>
              <label className="row">
                <span>检索条数 top-K</span>
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={cfg.rag_topk}
                  onChange={(e) => save("rag_topk", e.target.value)}
                />
              </label>
              <label className="row">
                <span>Embedding 模型</span>
                <input
                  type="text"
                  value={cfg.embedding_model || ""}
                  onChange={(e) => save("embedding_model", e.target.value)}
                />
              </label>
              <p className="hint">
                向量化需要支持 /v1/embeddings 的供应商（DeepSeek 不支持，实测 404；Qwen 的 text-embedding-v3 可用）。
              </p>
              <div className="row">
                <button className="send tiny" onClick={doIngest} disabled={busy === "ingest"}>
                  {busy === "ingest" ? "索引中…" : "重建当前工作区索引"}
                </button>
                <button className="send ghost tiny" onClick={() => ask("ragStats").then((r) => setRag(r?.data?.stats || ""))}>
                  刷新统计
                </button>
              </div>
              {rag ? <pre className="claw-out" style={{ maxHeight: 120 }}>{rag}</pre> : null}
              <div className="row">
                <input
                  type="text"
                  placeholder="试检索：输入一句话"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && doQuery()}
                />
                <button className="send ghost tiny" onClick={doQuery} disabled={busy === "query"}>检索</button>
              </div>
              {hits ? (
                hits.length === 0 ? (
                  <p className="hint">没有命中（先重建索引，或换个说法）</p>
                ) : (
                  <div className="hits">
                    {hits.map((h, i) => (
                      <div className="hit" key={i}>
                        <div className="hit-head">
                          <span className="hit-path" title={h.path}>{h.path}</span>
                          {h.score != null ? <span className="hit-score">{Number(h.score).toFixed(3)}</span> : null}
                        </div>
                        <div className="hit-text">{(h.snippet || "").slice(0, 240)}</div>
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </section>

            <section>
              <h4>引擎</h4>
              <label className="row">
                <span>使用自有引擎（Agent Teams 自研）</span>
                <input
                  type="checkbox"
                  checked={cfg.own_engine === true}
                  onChange={(e) => save("own_engine", e.target.checked ? "1" : "0")}
                />
              </label>
              <p className="hint">
                {cfg.own_engine_env
                  ? "⚠ 当前被环境变量 AT_OWN_ENGINE=1 强制开启，这里的开关不生效。"
                  : cfg.own_engine
                    ? "正在使用自研引擎：17 个工具、持久 shell（cwd/环境变量跨命令保留）、危险操作需要你批准。"
                    : "当前使用内置引擎。开启后切到自研引擎 —— 下一轮对话生效，不用重启。"}
              </p>
            </section>
            </>
            )}

            {sec === "about" && (
            <>

            <section>
              <h4>授权</h4>
              <div className={"lic-state " + (!lic ? "" : lic.valid ? "good" : lic.isTrial ? "warn" : "bad")}>
                <div className="lic-title">
                  {!lic ? "读取中…" : lic.valid
                    ? `已授权：${lic.customer}（${lic.edition}）`
                    : lic.isTrial
                    ? `试用中：还剩 ${lic.trialDaysLeft} 天（共 ${lic.trialTotal} 天）`
                    : lic.error ? "授权校验失败：" + lic.error : "试用已结束"}
                </div>
                <div className="lic-sub">
                  {!lic ? "" : lic.valid
                    ? (lic.expires ? `有效期至 ${lic.expires}` : "有效期：永久")
                    : lic.isTrial ? "试用期内功能完整；到期后需要导入授权文件。" : "把机器码发给卖家，拿到 .lic 后导入。"}
                </div>
              </div>
              <div className="row">
                <code className="machine">{lic?.machine || ""}</code>
                <button className="send ghost tiny" onClick={copyMachine}>复制</button>
              </div>
              <textarea
                className="prompt-area"
                style={{ minHeight: 70 }}
                placeholder="把 .lic / .json 授权文件内容整段粘贴到这里"
                value={licText}
                onChange={(e) => setLicText(e.target.value)}
              />
              <div className="row">
                <span className="hint" style={{ flex: 1 }}>买授权时把机器码发给卖家</span>
                <button className="send tiny" onClick={importLicense}>导入授权</button>
              </div>
            </section>

            <section>
              <h4>关于</h4>
              <div className="row">
                <span className="hint" style={{ flex: 1 }}>
                  Agent Teams · React 界面 · claw 引擎 · 无 WPF
                </span>
                <button
                  className="send ghost tiny"
                  onClick={() => reveal(document.body.dataset.dataDir || "")}
                  disabled
                >
                  数据目录
                </button>
              </div>
            </section>
            </>
            )}

            {msg ? <div className="toast">{msg}</div> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
