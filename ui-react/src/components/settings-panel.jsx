/**
 * 设置面板（2026-11-22 从 main.jsx 抽出，原 1367-2154 行）
 *
 * 主题 / 模型 / 权限 / 工作区等全局设置。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { applyTheme } from "../lib/theme.js";
import { findProvider, modelsOf, normalizeBase } from "../providers.js";
import { MenuSelect } from "./menu-select.jsx";
import { AgentPanel } from "./agent-panel.jsx";
import { UiLibrarySettings } from "./ui-library-settings.jsx";

export function SettingsPanel({ onClose, initialSection = "appearance" }) {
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
  const [sec, setSec] = useState(initialSection); // 分栏设置：当前分类页

  // 2026-11-26：打开动画改成**纯 CSS 关键帧**（不再等两帧 rAF、不再 420ms）
  //
  // 旧写法用双 requestAnimationFrame 设 open 再靠 420ms transition 长大：
  //   · 从齿轮按钮 36px 长到 880×760，缩放比 ~0.04，前 300ms 基本看不清内容；
  //   · 窗口被遮挡/最小化时 rAF 被浏览器节流，面板会一直停在按钮大小；
  //   · 遮罩还是 2px + 7px 两层磨砂，全屏 backdrop-filter 很吃 GPU。
  // 现在：CSS animation `set-open` 200ms 从按钮矩形长到最终矩形；
  // 遮罩改成和「团队」弹窗完全一致的暗化（无磨砂），关闭直接卸载。
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const beginClose = useCallback(() => onClose(), [onClose]);
  const [clawOut, setClawOut] = useState("");
  // v46.0
  const [perm, setPerm] = useState("workspace-write");
  // 审批策略（2026-11-27，DSH interaction-user-approval 的 per-session policy）
  const [approval, setApproval] = useState("ask");
  // 权限档（2026-11-27，DSH interaction-permission-presets 的产品版）：一次写 sandbox + approval
  const [preset, setPreset] = useState("standard");
  const [memList, setMemList] = useState([]);
  const [memText, setMemText] = useState("");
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
    ask("groupPerm").then((r) => {
      if (r?.data?.mode) setPerm(r.data.mode);
      if (r?.data?.approval) setApproval(r.data.approval);
      if (r?.data?.preset) setPreset(r.data.preset);
    });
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
    if (r?.data?.preset) setPreset(r.data.preset);
    flash("权限模式：" + (r?.data?.mode || mode));
  };

  const setApprovalPolicy = async (value) => {
    const r = await ask("groupPerm", { approval: value });
    if (r?.data?.approval) setApproval(r.data.approval);
    if (r?.data?.preset) setPreset(r.data.preset);
    flash("审批策略：" + (value === "never" ? "从不询问（危险操作直接拒绝）" : value === "allow" ? "总是允许（自动批准）" : "需要时问我"));
  };

  /** 权限档：一次设好 sandbox + approval（DSH 权限预设的产品版）。 */
  const setPermissionPreset = async (value) => {
    const r = await ask("groupPerm", { preset: value });
    if (r?.data?.mode) setPerm(r.data.mode);
    if (r?.data?.approval) setApproval(r.data.approval);
    if (r?.data?.preset) setPreset(r.data.preset);
    flash("权限档：" + (value === "yolo" ? "无人值守（危险操作直接拒绝）" : value));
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

  // 2026-11-26：改成和「团队」弹窗**同一套动画**（`sheet-in`：淡入 + 上浮 + 轻微缩放，220ms）。
  //
  // 不再做"从齿轮按钮原地放大"的 FLIP：那个动画从 36px 缩放到 880×760，
  // 前 300ms 内容看不清，而且依赖浏览器出帧（窗口被遮挡时会卡在按钮大小）。
  // 现在几何一次算到最终位置，动画只动 opacity/transform，任何情况下都是可读的。
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const w = Math.min(880, vw * 0.94);
  const h = Math.min(760, vh * 0.92);
  const style = {
    left: Math.max(12, (vw - w) / 2),
    top: Math.max(12, (vh - h) / 2),
    width: w,
    height: h,
  };

  return (
    <div className="ov-mask set-mask open" onClick={beginClose}>
      <div
        className="ov-card set-card open"
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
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
                ["ui", "UI 库"],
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

            {sec === "ui" && (
              <UiLibrarySettings
                value={cfg.ui_libraries}
                onChange={async (next) => {
                  setCfg((current) => (current ? { ...current, ui_libraries: next } : current));
                  await save("ui_libraries", JSON.stringify(next));
                }}
              />
            )}

            {sec === "engine" && (
            <>
            <section>
              {/* 引擎选择器 / claw 就绪状态 / 模块状态列表已移除（2026-11-08）
                  原因：claw 是早期 Rust 引擎，包里根本没有 claw.exe。
                  2026-11-24 起引擎只剩 DSH 一条，这一页也不再给"选引擎"的错觉。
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
                <span>权限档</span>
                <select value={preset} onChange={(e) => setPermissionPreset(e.target.value)}>
                  <option value="readonly">只读（看代码 / 审计）</option>
                  <option value="standard">标准（工作区可写，推荐）</option>
                  <option value="full">完全权限（可信项目）</option>
                  <option value="yolo">无人值守（完全权限 + 从不询问）</option>
                  <option value="custom">自定义（下面的两个旋钮）</option>
                </select>
              </label>
              <label className="row">
                <span>权限模式</span>
                <select value={perm} onChange={(e) => setPermission(e.target.value)}>
                  <option value="read-only">只读（不许写文件、不许跑命令）</option>
                  <option value="workspace-write">工作区可写（推荐）</option>
                  <option value="danger-full-access">完全权限（不弹批准，谨慎）</option>
                </select>
              </label>
              <label className="row">
                <span>审批策略</span>
                <select value={approval} onChange={(e) => setApprovalPolicy(e.target.value)}>
                  <option value="ask">需要时问我（默认：弹卡/排队）</option>
                  <option value="allow">总是允许（自动批准，不弹卡）</option>
                  <option value="never">从不询问（需要审批的操作直接拒绝）</option>
                </select>
              </label>
              <p className="hint">
                这个模式会作为 --permission-mode 交给引擎；只读模式下只开放 read_file / glob_search / grep_search。
              </p>
              <p className="hint">
                「从不询问」用于无人值守：高危操作会 fail-closed 直接拒绝（不弹卡、不排队），
                审计仍记在会话轨迹里（approval/asked → approval/decided）。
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
              {/* 2026-11-24：自有引擎 / inproc / headless 已删除，产品只有 DSH 一条通道，
                  所以这里不再提供「用哪个引擎」的开关 —— 有开关就等于暗示还有第二条路。 */}
              <p className="hint">
                AI 通道固定为 DSH 引擎（engine/）：工具、流式、用量、审批都走它。
                引擎诊断见「查看引擎状态」。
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
