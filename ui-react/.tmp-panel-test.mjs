
    import React, { useCallback, useEffect, useMemo, useState } from "react";
    const Avatar = ({ name, src, big }) => {
    const [failed, setFailed] = useState(false);
    const s = src && !failed ? src : null;
    return s
      ? React.createElement("img", { className: big ? "avatar big" : "avatar", src: s, alt: name, onError: () => setFailed(true) })
      : React.createElement("div", { className: big ? "avatar big letter" : "avatar letter" }, (name || "?").slice(0, 1).toUpperCase());
  };
  const appConfirm = async () => true;
    const ask = (cmd, payload) => window.fetch(window.__AT_BRIDGE__.url + "/cmd", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cmd, ...payload })
    }).then(r => r.json());
    /** AI 管理（v24.2）：列表 + 编辑表单 */
function AgentPanel({ onClose, pickName }) {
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

  const load = useCallback(async () => {
    const r = await ask("agents");
    if (r?.data) {
      setList(r.data);
      // pickName：从 AI 卡「编辑」进来时，直接选中那个 AI（找不到就回落到第一个）
      setCur((c) => c || r.data.find((a) => a.name === pickName) || r.data[0] || null);
    }
  }, [pickName]);

  useEffect(() => {
    load();
  }, [load]);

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
                  systemPrompt: "", color: "#4A6BF5", thinking: "low" };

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
    await ask("saveAgent", {
      agentId: cur.id,
      name: cur.name,
      baseUrl: cur.baseUrl,
      model: cur.model,
      apiKey: cur.apiKey || "",
      systemPrompt: cur.systemPrompt,
      color: cur.color || "#4A6BF5",
      thinking: cur.thinking ?? "low",
      // 头像一起存（后端 UPDATE 里以前没有 avatar 这一列，会被丢掉）
      avatar: cur.avatar || "",
    });
    setMsg("已保存");
    setTimeout(() => setMsg(""), 1200);
    await load();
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
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet wide" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>AI 管理（{list.length}）</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>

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
                <label className="row">
                  <span>API Key</span>
                  <input type="password" placeholder={cur.hasKey ? "已保存（留空不修改）" : "粘贴密钥"}
                         value={cur.apiKey || ""} onChange={(e) => setCur({ ...cur, apiKey: e.target.value })} />
                </label>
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
                  <h4>系统提示</h4>
                  <textarea className="prompt-area" value={cur.systemPrompt || ""}
                            onChange={(e) => setCur({ ...cur, systemPrompt: e.target.value })} />
                </section>
                <div className="row">
                  <span className="hint">
                    {cur.id ? "密钥：" + (cur.hasKey || cur.apiKey ? "已配置" : "未配置") : "新建后保存即生效"}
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


    export default AgentPanel;
  