/**
 * 成员配置面板（2026-11-22 从 main.jsx 抽出，原 4792-5267 行）
 *
 * 单个 AI 的模型 / BaseUrl / Key / 头像配置。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { Avatar } from "./avatar.jsx";
import { findProvider, modelsOf, normalizeBase } from "../providers.js";

export function AgentPanel({ onClose, pickName, embedded = false }) {
  const [list, setList] = useState([]);
  const [cur, setCur] = useState(null);
  const [msg, setMsg] = useState("");
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState("");
  const [fetching, setFetching] = useState(false);
  // 厂商目录：BaseUrl / 模型两个下拉框的数据源
  const [catalog, setCatalog] = useState([]);
  // 当前选中的厂商 id（'' = 未匹配任何厂商 / 手动自定义）
  const [vendor, setVendor] = useState("");
  // 从网关实时拉到的模型列表（按厂商 id 存）
  const [liveModels, setLiveModels] = useState({});
  const [pulling, setPulling] = useState(false);
  // 成员能力预设（工具白名单 + 沙箱档）：空 = 跟随角色/会话默认
  const [preset, setPreset] = useState({ sandbox: "", tools: [] });
  // 成员代码执行后端：builtin = 统一 DSH；cli = 该成员自己的原生 CLI
  const [cli, setCli] = useState({
    mode: "builtin",
    preset: "codex",
    command: "codex",
    args: [],
    useMemberModel: false,
  });
  // CLI 可用性探测结果（只跑 --version，不消耗模型额度）
  const [cliProbe, setCliProbe] = useState(null);

  const load = useCallback(async () => {
    const r = await ask("agents");
    if (r?.data) {
      setList(r.data);
      // pickName：从 AI 卡「编辑」进来时，直接选中那个 AI（找不到就回落到第一个）
      setCur((c) =>
        c ||
        // pickName = "__new__"：从「＋ → 新建 AI」进来，直接给一张空白表单
        (pickName === "__new__" ? { ...blank } : null) ||
        r.data.find((a) => a.name === pickName) ||
        r.data[0] ||
        null,
      );
    }
  }, [pickName]);

  useEffect(() => {
    load();
  }, [load]);

  // 选中成员后读它自己的能力预设（新建成员没有 id，先清空）
  useEffect(() => {
    let alive = true;
    if (!cur?.id) {
      setPreset({ sandbox: "", tools: [] });
      setCli({ mode: "builtin", preset: "codex", command: "codex", args: [], useMemberModel: false });
      return () => { alive = false; };
    }
    ask("memberPreset", { agentId: cur.id }).then((r) => {
      if (!alive) return;
      setPreset({
        sandbox: String(r?.data?.preset?.sandbox || ""),
        tools: Array.isArray(r?.data?.preset?.tools) ? r.data.preset.tools : [],
      });
    });
    ask("memberCli", { agentId: cur.id }).then((r) => {
      if (!alive) return;
      const next = r?.data?.config;
      setCli({
        mode: String(next?.mode || "builtin"),
        preset: String(next?.preset || "codex"),
        command: String(next?.command || "codex"),
        args: Array.isArray(next?.args) ? next.args : [],
        useMemberModel: next?.useMemberModel === true,
      });
    });
    return () => { alive = false; };
  }, [cur?.id]);

  // 厂商目录：只读一次
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await ask("providers");
        const ps = r?.data?.providers;
        if (alive && Array.isArray(ps)) setCatalog(ps);
      } catch {
        /* 目录拿不到就退回纯文本输入 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /**
   * 选中某个 AI 时，反推它属于哪个厂商（按 baseUrl 匹配）。
   * 匹配到就把 vendor 设成该厂商，模型下拉就会只显示它的模型。
   */
  useEffect(() => {
    const b = String(cur?.baseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
    if (!catalog.length || !b) return;
    let hit = catalog.find((p) => String(p.baseUrl).replace(/\/+$/, "").toLowerCase() === b);
    if (!hit) {
      // 退一步按主机名匹配（路径可能带兼容前缀）
      const hostOf = (u) => {
        try {
          return new URL(u).host.toLowerCase();
        } catch {
          return String(u).split("/")[0].toLowerCase();
        }
      };
      const bh = hostOf(b);
      hit = catalog.find((p) => hostOf(p.baseUrl) === bh);
    }
    if (hit) setVendor((v) => (v === hit.id ? v : hit.id));
  }, [cur?.baseUrl, catalog]);

  /** 当前厂商的对象 */
  const vendorObj = useMemo(
    () => catalog.find((p) => p.id === vendor) || null,
    [catalog, vendor],
  );

  /**
   * 当前可选的模型列表：
   * 优先用从网关实时拉的（最新），没有就用目录里的。
   */
  const modelOptions = useMemo(() => {
    if (!vendorObj) return [];
    const live = liveModels[vendorObj.id];
    if (Array.isArray(live) && live.length) {
      return live.map((id) => {
        const meta = vendorObj.models.find((m) => m.id === id);
        return { id, name: meta?.name ?? id, reasoning: meta?.reasoning ?? false };
      });
    }
    return vendorObj.models ?? [];
  }, [vendorObj, liveModels]);

  /**
   * 厂商下拉分组：国产直连 / 聚合中转 / 海外直连。
   * 靠 baseUrl 的域名判断归属，判不了就归到「其他」。
   */
  const vendorGroups = useMemo(() => {
    const isCN = (u) =>
      /(bigmodel|deepseek|moonshot|minimax|qianwen|dashscope|aliyun|volces|stepfun|baichuan|xf-yun|siliconflow|qianfan|xiaomimimo|ant-ling)/i.test(u);
    const isAgg = (u) =>
      /(openrouter|siliconflow|opencode|together|baseten|huggingface|cloudflare|vercel|githubcopilot|fireworks|nvidia)/i.test(u);
    const g = { cn: [], agg: [], intl: [], other: [] };
    for (const p of catalog) {
      if (isCN(p.baseUrl)) g.cn.push(p);
      else if (isAgg(p.baseUrl)) g.agg.push(p);
      else if (/\.(ai|com|io|net|org|cn|co)\b/i.test(p.baseUrl)) g.intl.push(p);
      else g.other.push(p);
    }
    return [
      { id: "cn", label: "国产直连", items: g.cn },
      { id: "agg", label: "聚合 / 中转", items: g.agg },
      { id: "intl", label: "海外直连", items: g.intl },
      { id: "other", label: "其他", items: g.other },
    ].filter((x) => x.items.length);
  }, [catalog]);

  const blank = { id: "", name: "", baseUrl: "https://api.deepseek.com", model: "", hasKey: false,
                  systemPrompt: "", color: "#4A6BF5", thinking: "low", contextWindow: 131072 };

  /**
   * 选厂商 → 自动填 BaseUrl + 切到该厂商的模型
   * （保留同厂商内的当前模型，若不在则取第一个）
   */
  const pickVendor = (id) => {
    setVendor(id);
    const p = catalog.find((x) => x.id === id);
    if (!p) return;
    const live = liveModels[p.id];
    const models =
      Array.isArray(live) && live.length
        ? live.map((mid) => ({ id: mid, name: p.models?.find((m) => m.id === mid)?.name ?? mid }))
        : (p.models ?? []);
    setCur((c) => {
      if (!c) return c;
      const stillThere = models.some((m) => m.id === c.model);
      return {
        ...c,
        baseUrl: p.baseUrl,
        model: stillThere ? c.model : (models[0]?.id ?? ""),
      };
    });
  };

  /** 选模型 → 模型名写进 cur；baseUrl 不动（已由厂商决定） */
  const pickModel = (id) => {
    setCur((c) => (c ? { ...c, model: id } : c));
  };

  /** 从网关实时拉模型列表（厂商上新/下架模型时用） */
  const pullModels = async () => {
    if (!cur?.baseUrl) return;
    setPulling(true);
    setTestMsg("");
    try {
      const r = await ask("agentModels", {
        agentId: cur.id,
        baseUrl: cur.baseUrl,
        apiKey: cur.apiKey || "",
      });
      const d = r?.data;
      if (d?.ok && Array.isArray(d.models) && d.models.length) {
        const vid = vendorObj?.id ?? vendor;
        if (vid) setLiveModels((m) => ({ ...m, [vid]: d.models }));
        setTestMsg(
          cur.model && !d.models.includes(cur.model)
            ? `网关返回 ${d.models.length} 个模型，但当前模型 ${cur.model} 不在其中（可能已下架）`
            : `网关返回 ${d.models.length} 个模型`,
        );
      } else {
        setTestMsg("拉取失败：" + (d?.error || "未知原因"));
      }
    } catch (e) {
      setTestMsg("拉取失败：" + String(e?.message ?? e).slice(0, 80));
    } finally {
      setPulling(false);
    }
    setTimeout(() => setTestMsg(""), 2600);
  };

  const save = async () => {
    if (!cur) return;
    await ask("saveAgent", {      agentId: cur.id,
      name: cur.name,
      baseUrl: cur.baseUrl,
      model: cur.model,
      apiKey: cur.apiKey || "",
      systemPrompt: cur.systemPrompt,
      color: cur.color || "#4A6BF5",
      thinking: cur.thinking ?? "low",
      // 上下文窗口（2026-11-07）：DSH 的 compaction 阈值按它算
      contextWindow: Number(cur.contextWindow) || 131072,
      // 头像一起存（后端 UPDATE 里以前没有 avatar 这一列，会被丢掉）
      avatar: cur.avatar || "",
      // 能力预设：工具白名单 + 沙箱（空 = 跟随角色/会话默认）
      presetSandbox: preset.sandbox,
      presetTools: preset.tools,
      cliMode: cli.mode,
      cliPreset: cli.preset,
      cliCommand: cli.command,
      cliArgs: cli.args,
      cliUseMemberModel: cli.useMemberModel,
    });
    setMsg("已保存");
    setTimeout(() => setMsg(""), 1200);
    await load();
  };

  /**
   * 执行方式/CLI 配置改完立即落库。
   *
   * 以前这些字段只跟着底部「保存」按钮走，用户改完下拉框直接关面板就丢；
   * 重新打开又变回“内置 DSH”。这里单独走 memberCliSet，只写 CLI 配置，
   * 不碰成员其他字段，避免“只是改个执行方式”却要重存整张表单。
   */
  const updateCli = (patch) => {
    const next = { ...cli, ...patch };
    setCli(next);
    if (patch.preset !== undefined || patch.command !== undefined) setCliProbe(null);
    if (!cur?.id) return;
    ask("memberCliSet", {
      agentId: cur.id,
      mode: next.mode,
      preset: next.preset,
      command: next.command,
      args: next.args,
      useMemberModel: next.useMemberModel,
    }).then((r) => {
      if (r?.error || r?.data?.ok === false) {
        setMsg("执行方式保存失败：" + String(r?.error || r?.data?.error || "未知原因").slice(0, 80));
      } else {
        setMsg("执行方式已保存");
      }
      setTimeout(() => setMsg(""), 1600);
    }).catch((e) => {
      setMsg("执行方式保存失败：" + String(e?.message ?? e).slice(0, 80));
    });
  };

  const probeCli = async () => {
    if (!cli.command.trim()) {
      setCliProbe({ ok: false, error: "CLI 命令为空" });
      return;
    }
    setCliProbe({ pending: true, ok: false, error: "" });
    try {
      const r = await ask("memberCliProbe", { preset: cli.preset, command: cli.command, args: cli.args });
      setCliProbe(r?.data || { ok: false, error: "探测失败" });
    } catch (e) {
      setCliProbe({ ok: false, error: String(e?.message ?? e) });
    }
  };

  const fetchAvatar = async () => {
    if (!cur?.id) return;
    setFetching(true);
    setTestMsg("");
    // try/finally：之前没有保护，ask 一旦抛异常（后端挂了/桥断了），
    // setFetching(false) 就不执行 → 按钮永久卡在"联网查找中…"。
    let r = null;
    try {
      r = await ask("avatarResolve", { agentId: cur.id });
    } catch (e) {
      setTestMsg("头像抓取失败：" + String(e?.message ?? e).slice(0, 80));
      setTimeout(() => setTestMsg(""), 2200);
      return;
    } finally {
      setFetching(false);
    }
    const d = r?.data;
    // ★ 后端返回的字段是 avatar（Rust 契约 BridgeHandler.cs:395），
    //   之前后端写成 data、前端读 d.avatar → 抓到也显示不出来。
    if (d?.ok && d.avatar) {
      setCur((c) => (c ? { ...c, avatar: d.avatar } : c));
      setTestMsg("头像已更新（" + (d.domain || "") + "）");
      await load();
    } else {
      setTestMsg("没找到头像：" + (d?.error || d?.domain || "未知原因"));
    }
    setTimeout(() => setTestMsg(""), 2200);
  };

  const test = async () => {
    if (!cur?.id) return;
    setTesting(true);
    setTestMsg("");
    let r = null;
    try {
      r = await ask("agentTest", { agentId: cur.id });
    } catch (e) {
      setTestMsg("连接失败：" + String(e?.message ?? e).slice(0, 80));
      return;
    } finally {
      setTesting(false);
    }
    const d = r?.data;
    // 后端成功时返回 { ok, ms, reply }（**没有 status 字段**），
    // 之前这里拼的是 "HTTP " + d.status → 成功也显示 "HTTP undefined"。
    // 改成显示真实耗时；status 只在失败时有意义。
    setTestMsg(
      d?.ok
        ? "连接正常" + (d.ms != null ? `（${d.ms}ms）` : "")
        : "连接失败：" + (d?.error || ("HTTP " + (d?.status ?? "?"))) + (d?.body ? " " + String(d.body).slice(0, 80) : "")
    );
  };

  const del = async () => {
    if (!cur?.id) return;
    if (!(await appConfirm(`删除 AI「${cur.name}」？`))) return;
    await ask("deleteAgent", { agentId: cur.id });
    setCur(null);
    await load();
  };

  return (
    <div className={embedded ? "agent-embed" : "sheet-mask"} onClick={embedded ? undefined : onClose}>
      <div className={embedded ? "agent-embed-inner" : "sheet wide"} onClick={(e) => e.stopPropagation()}>
        {embedded ? (
          <div className="agent-embed-head">
            <span>AI 管理（{list.length}）</span>
            <button className="send tiny" onClick={() => setCur(null)}>
              + 新建 AI
            </button>
          </div>
        ) : (
          <header className="sheet-head">
            <span>AI 管理（{list.length}）</span>
            <button className="x" onClick={onClose}>✕</button>
          </header>
        )}

        <div className="agent-body">
          <aside className="agent-list">
            {list.map((a) => (
              <button
                key={a.id || a.name}
                className={"agent-item" + (cur && cur.name === a.name && cur.baseUrl === a.baseUrl ? " on" : "")}
                onClick={() => setCur(a)}
              >
                <span className="agent-dot" />
                {a.name}
              </button>
            ))}
            <button className="agent-item add" onClick={() => setCur({ ...blank })}>＋ 新建 AI</button>
          </aside>

          <div className="agent-form">
            {!cur ? (
              <div className="empty">选一个 AI 或新建</div>
            ) : (
              <>
                <label className="row">
                  <span>名称</span>
                  <input type="text" value={cur.name || ""} onChange={(e) => setCur({ ...cur, name: e.target.value })} />
                </label>
                {/* 厂商：选了就自动填 BaseUrl，并把模型下拉切到该厂商的清单 */}
                <label className="row">
                  <span>厂商</span>
                  <select
                    value={vendor}
                    onChange={(e) => pickVendor(e.target.value)}
                    title="选厂商后自动填 BaseUrl 与模型清单"
                  >
                    <option value="">— 自定义 / 未匹配 —</option>
                    {vendorGroups.map((g) => (
                      <optgroup key={g.id} label={g.label}>
                        {g.items.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}（{p.totalModels ?? p.models?.length ?? 0} 个模型）
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <label className="row">
                  <span>BaseUrl</span>
                  <input
                    type="text"
                    value={cur.baseUrl || ""}
                    onChange={(e) => setCur({ ...cur, baseUrl: e.target.value })}
                    placeholder="https://api.example.com/v1"
                  />
                </label>
                {/* 模型：按当前厂商过滤，同厂商的多个模型可自由切换 */}
                <label className="row">
                  <span>模型</span>
                  <div className="row-model">
                    <select
                      value={cur.model || ""}
                      onChange={(e) => pickModel(e.target.value)}
                      disabled={!vendorObj || !modelOptions.length}
                      title={vendorObj ? "同一厂商的模型可以直接在这里切换" : "先选厂商，或在下方手动填写"}
                    >
                      <option value="">
                        {vendorObj ? "— 选择模型 —" : "— 选厂商后可选 —"}
                      </option>
                      {/* 当前模型不在清单里（自定义填的 / 厂商新上的）→ 保留它，别被下拉框吞掉 */}
                      {cur.model && !modelOptions.some((m) => m.id === cur.model) ? (
                        <option value={cur.model}>{cur.model}（不在清单里）</option>
                      ) : null}
                      {modelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}（{m.id}）
                        </option>
                      ))}
                    </select>
                    <button
                      className="send ghost tiny"
                      onClick={pullModels}
                      disabled={pulling || !cur.baseUrl}
                      title="实时问网关要一份真实可用模型列表"
                    >
                      {pulling ? "拉取中…" : "从网关拉"}
                    </button>
                  </div>
                </label>
                {/* 手填模型：目录会过时，厂商新上的模型目录里可能还没有 */}
                <label className="row">
                  <span>模型 ID</span>
                  <input
                    type="text"
                    value={cur.model || ""}
                    onChange={(e) => setCur({ ...cur, model: e.target.value })}
                    placeholder="也可直接手填模型 id，如 glm-5.3"
                  />
                </label>
                {cli.mode === "builtin" ? (
                  <label className="row">
                    <span>API Key</span>
                    <input type="password" placeholder={cur.hasKey ? "已保存（留空不修改）" : "粘贴密钥"}
                           value={cur.apiKey || ""} onChange={(e) => setCur({ ...cur, apiKey: e.target.value })} />
                  </label>
                ) : (
                  <div className="row">
                    <span className="hint">原生 CLI 模式使用该 CLI 自己保存的登录凭据，不需要在这里填写 API Key。</span>
                  </div>
                )}
                <div className="row">
                  <span>头像</span>
                  <div className="row-actions" style={{ marginLeft: "auto" }}>
                    <Avatar name={cur.name} src={cur.avatar} big />
                    <button className="send ghost tiny" onClick={fetchAvatar} disabled={fetching || !cur.id}>
                      {fetching ? "联网查找中…" : "自动获取头像"}
                    </button>
                    {cur.apiKey || cur.hasKey ? null : null}
                  </div>
                </div>
                <section>
                  <h4>代码执行后端</h4>
                  <label className="row">
                    <span>执行方式</span>
                    <select
                      value={cli.mode}
                      onChange={(e) => updateCli({ mode: e.target.value })}
                    >
                      <option value="builtin">内置 DSH（团队统一工具）</option>
                      <option value="cli">成员自己的原生 CLI</option>
                    </select>
                  </label>
                  {cli.mode === "cli" ? (
                    <>
                      <label className="row">
                        <span>CLI 类型</span>
                        <select
                          value={cli.preset}
                          onChange={(e) => {
                            const preset = e.target.value;
                            const command = {
                              codex: "codex",
                              claude: "claude",
                              dsh: "dsh",
                              qwen: "qwen",
                              kimi: "kimi",
                              gemini: "gemini",
                              minimax: "mcode",
                              crush: "crush",
                              custom: "",
                            }[preset] || "";
                            updateCli({ preset, command });
                          }}
                        >
                          <option value="codex">Codex CLI</option>
                          <option value="claude">Claude Code</option>
                          <option value="dsh">DeepSeek DSH</option>
                          <option value="qwen">Qwen Code</option>
                          <option value="kimi">Kimi Code</option>
                          <option value="gemini">Gemini CLI</option>
                          <option value="minimax">MiniMax Code</option>
                          <option value="crush">Crush (GLM)</option>
                          <option value="custom">自定义 CLI</option>
                        </select>
                      </label>
                      <label className="row">
                        <span>命令</span>
                        <input
                          type="text"
                          value={cli.command}
                          onChange={(e) => updateCli({ command: e.target.value })}
                          placeholder={cli.preset === "custom" ? "例如 my-agent-cli" : cli.preset}
                        />
                      </label>
                      <div className="row">
                        <span>可用性</span>
                        <div className="row-actions" style={{ marginLeft: "auto" }}>
                          <button className="send ghost tiny" onClick={probeCli} disabled={cliProbe?.pending}>
                            {cliProbe?.pending ? "检测中…" : "检测 CLI"}
                          </button>
                          <span className="hint">
                            {cliProbe?.pending
                              ? "…"
                              : cliProbe
                                ? cliProbe.ok
                                  ? `可用${cliProbe.version ? ` · v${cliProbe.version}` : ""}${cliProbe.supported === false ? "（版本未验证，失败会回退内置 DSH）" : ""}`
                                  : `不可用：${String(cliProbe.error || "未知原因").slice(0, 60)}`
                                : "未检测"}
                          </span>
                        </div>
                      </div>
                      {cliProbe?.adapter ? (
                        <div className="row">
                          <span>适配器</span>
                          <span className="hint">
                            {cliProbe.adapter.label} · Tier {cliProbe.adapter.tier} · {cliProbe.adapter.parse}
                            {" · "}能力：结构化事件{cliProbe.adapter.caps?.structuredEvents ? " ✓" : " ✗"}
                            {" / "}usage{cliProbe.adapter.caps?.usage ? " ✓" : " ✗"}
                            {cliProbe.errorCode ? ` · 错误码：${cliProbe.errorCode}` : ""}
                          </span>
                        </div>
                      ) : null}
                      {cliProbe && !cliProbe.ok && cliProbe.adapter?.setupHint ? (
                        <div className="row">
                          <span>安装提示</span>
                          <span className="hint">{cliProbe.adapter.setupHint}</span>
                        </div>
                      ) : null}
                      <label className="row">
                        <span>额外参数</span>
                        <textarea
                          rows={3}
                          value={cli.args.join("\n")}
                          onChange={(e) =>
                            updateCli({
                              args: e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
                            })
                          }
                          placeholder="每行一个参数；不要在这里写任务提示，任务会从 stdin 传入"
                        />
                      </label>
                      <label className="row">
                        <span>模型参数</span>
                        <select
                          value={cli.useMemberModel ? "yes" : "no"}
                          onChange={(e) => updateCli({ useMemberModel: e.target.value === "yes" })}
                        >
                          <option value="no">使用 CLI 自己的默认模型</option>
                          <option value="yes">传入上面配置的模型 ID</option>
                        </select>
                      </label>
                      <div className="row">
                        <span className="hint">
                          原生 CLI 使用自己的登录方式、代码工具和工具权限；任务卡权限会映射到 CLI 的沙箱/权限模式。
                          规划与团队消息工具仍走内置通道；任务提示通过 stdin 传入，工作目录为当前项目。
                        </span>
                      </div>
                    </>
                  ) : null}
                </section>
                <section>
                  <h4>能力预设（可选）</h4>
                  <label className="row">
                    <span>沙箱</span>
                    <select
                      value={preset.sandbox}
                      onChange={(e) => setPreset({ ...preset, sandbox: e.target.value })}
                    >
                      <option value="">跟随会话权限</option>
                      <option value="read-only">只读</option>
                      <option value="workspace-write">工作区可写</option>
                      <option value="danger-full-access">完全权限</option>
                    </select>
                  </label>
                  <label className="row">
                    <span>工具白名单</span>
                    <textarea
                      rows={3}
                      placeholder="每行一个工具名（read / grep / write…）；留空 = 角色默认。只能收紧，不会放大"
                      value={preset.tools.join("\n")}
                      onChange={(e) => setPreset({ ...preset, tools: e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) })}
                    />
                  </label>
                </section>
                <section>
                  <h4>思考强度</h4>
                  <div className="think-level">
                    {[
                      { v: "low", t: "低（默认）", d: "思维链最短，最省 token、响应最快" },
                      { v: "medium", t: "中", d: "适度推理，复杂任务更稳" },
                      { v: "high", t: "高", d: "深度推理，最慢最费 token" },
                    ].map((o) => (
                      <button
                        key={o.v || "auto"}
                        className={"think-opt" + ((cur.thinking ?? "low") === o.v ? " on" : "")}
                        onClick={() => setCur({ ...cur, thinking: o.v })}
                        title={o.d}
                      >
                        <b>{o.t}</b>
                        <span>{o.d}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  {/* 上下文窗口（2026-11-07）：DSH 的 compaction 阈值 = 0.5 x 它 */}
                  <h4>上下文窗口</h4>
                  <div className="row">
                    <span>tokens</span>
                    <input
                      type="number"
                      min={8192}
                      max={2000000}
                      step={1024}
                      style={{ width: 140 }}
                      value={cur.contextWindow ?? 131072}
                      onChange={(e) =>
                        setCur({ ...cur, contextWindow: Number(e.target.value) || 0 })
                      }
                    />
                    <span className="hint" style={{ marginLeft: 8 }}>
                      超过它就会被压缩（实际阈值约 50%）
                    </span>
                  </div>
                  <div className="row">
                    <span className="hint">
                      常见值：DeepSeek / GLM / Qwen 128K → 131072 · kimi 256K → 262144 ·
                      不确定就留 131072（保守，更省钱也更快）
                    </span>
                  </div>
                </section>
                {/* 系统提示已移除（2026-11-07）；身份卡已废弃（2026-11-09）
                    这个 AI 在团队里的分工由负责人派活决定，规范来自「项目技能 + 契约」，
                    不再由一张身份卡决定。 */}
                <section>
                  <p className="hint">
                    这个 AI 在团队里的角色由负责人在规划时按人数派定；技术规范来自团队选定的「项目技能」。
                  </p>
                </section>
                <div className="row">
                  <span className="hint">
                    {cur.id
                      ? cli.mode === "cli"
                        ? `执行：${cli.preset} CLI`
                        : "密钥：" + (cur.hasKey || cur.apiKey ? "已配置" : "未配置")
                      : "新建后保存即生效"}
                    {testMsg ? " · " + testMsg : msg ? " · " + msg : ""}
                  </span>
                  <div className="row-actions">
                    {cur.id ? (
                      <button className="send ghost tiny" onClick={test} disabled={testing}>
                        {testing ? "测试中…" : "测试连接"}
                      </button>
                    ) : null}
                    {cur.id ? <button className="send ghost" onClick={del}>删除</button> : null}
                    <button className="send" onClick={save}>保存</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


/** Claw 面板（v27.0）：集成开源 claw-code（ultraworkers/claw-code，MIT）
 *  探测版本 / 工作区快照 / 输入任务运行 / 实时输出 / 停止 */
