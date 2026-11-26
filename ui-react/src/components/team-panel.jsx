/**
 * 团队面板（2026-11-22 从 main.jsx 抽出，原 3292-3802 行）
 *
 * 团队的成员 / 身份卡 / 工作区绑定管理。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { Avatar, GroupAvatar } from "./avatar.jsx";

export function TeamPanel({ onClose, workspaces, teams, onOpenTeam, onCreated }) {
  // ★ 团队页自己取全量分组（2026-11-08）
  //   以前用的是侧栏传进来的 teams，那份列表已经按"显示位置"过滤过，
  //   绑在当前工作区下的实例拿不到 → 团队页少一条子团队。
  const [ownTeams, setOwnTeams] = useState(null);
  // ★ 抽成函数：创建团队后要能**立刻**重新拉一次（2026-11-09）
  //   以前只在挂载时拉一次，所以"创建完列表不出现，退出再进来才有"。
  const loadTeams = useCallback(async () => {
    try {
      const r = await ask("groups");
      // 后端可能返回 { items } 也可能直接是数组，两种都接住
      const arr = r?.data?.items || (Array.isArray(r?.data) ? r.data : []);
      setOwnTeams(arr.filter((g) => g.kind === "work"));
    } catch {
      /* 拉不到就用外部传的 */
    }
  }, []);
  useEffect(() => { loadTeams(); }, [loadTeams]);
  const [expanded, setExpanded] = useState({});
  const [creating, setCreating] = useState(false);
  const [wsPick, setWsPick] = useState(workspaces?.[0]?.path || "");
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("👥");
  const [prompt, setPrompt] = useState("");
  const [agents, setAgents] = useState([]);
  const [agentAvatar, setAgentAvatar] = useState({});
  const [picked, setPicked] = useState({});     // agentId -> true（只记"选没选"）
  const [tags, setTags] = useState({});         // agentId -> 标签（后端="角色"，派活用）
  // 组队方式（2026-11-26）：auto = 只指定负责人，其他人由负责人按项目拉；
  // manual = 建团队时就把成员和角色选好（老流程）。
  const [organize, setOrganize] = useState("auto");
  // ★ 去身份卡（2026-11-09）：成员只记录"选了谁"；负责人/技能在左侧选
  const [skill, setSkill] = useState("");       // 项目技能（单选，只给负责人）
  const [skills, setSkills] = useState([]);     // 技能库清单
  const [hostId, setHostId] = useState("");     // 负责人（可留空=第一个成员）
  const [testerId, setTesterId] = useState(""); // 测试员（可空=跳过固定测试关卡）
  const [chooseFor, setChooseFor] = useState(null); // 展开/收起（现在没用，保留占位）
  const [msg, setMsg] = useState("");
  const [btnEnter, setBtnEnter] = useState(false); // 取消后按钮淡入
  const [cardOpen, setCardOpen] = useState(false);  // FLIP：静默态 → 展开态
  const [closing, setClosing] = useState(false);    // 缩回中
  const btnRef = useRef(null);      // 「＋ 新增团队」按钮
  const cardRef = useRef(null);     // 展开后的悬浮卡片
  const [btnRect, setBtnRect] = useState(null);     // 占位元素（按钮外形）的矩形
  const [slotReady, setSlotReady] = useState(false); // 面板入场动画结束后再显示按钮

  // 加载 AI 成员与技能（2026-11-09 去身份卡：不再拉 identityCards）
  useEffect(() => {
    if (!creating) return;
    (async () => {
      const [a, sk] = await Promise.all([ask("agents"), ask("skillList")]);
      const list = (a?.data?.items || a?.data || []).map((x) => ({ id: x.id, name: x.name, avatar: x.avatar }));
      setAgents(list);
      setAgentAvatar(Object.fromEntries(list.map((x) => [x.id, x.avatar || ""])));
      setSkills((sk?.data?.items || []).slice());
    })();
  }, [creating]);

  // 点击按钮：记录起点 → 渲染卡片
  // 量占位元素的矩形：常驻元素收起时就是长在这里、这么大
  // 占位位置会随面板入场、列表变化而变，所以多次重测（含展开/收起切换后）
  const measureSlot = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect?.();
    if (!r || !r.width) return;
    if (creating) return;   // 卡片展开期间冻结，避免重测把卡片拽走
    setBtnRect((prev) => {
      if (prev && Math.abs(prev.left - r.left) < 0.5 && Math.abs(prev.top - r.top) < 0.5
          && Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5) {
        return prev;   // 没变就不触发渲染
      }
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
  }, []);

  useLayoutEffect(() => {
    // 面板自身有入场动画，占位位置在动 —— 逐帧跟到位，按钮才不会滞后跳一下
    let raf = 0;
    const stopAt = performance.now() + 800;
    const tick = () => {
      measureSlot();
      if (performance.now() < stopAt) raf = requestAnimationFrame(tick);
    };
    tick();
    const t1 = setTimeout(measureSlot, 400);
    const t2 = setTimeout(measureSlot, 900);
    window.addEventListener("resize", measureSlot);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1); clearTimeout(t2);
      window.removeEventListener("resize", measureSlot);
    };
  }, [measureSlot, creating, (ownTeams || ownTeams || teams || []).length]);

  const startCreate = () => {
    // 面板此时已经稳定，直接量按钮真实位置作为动画起点（不用跨帧跟随，天然不跳）
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };

  // 卡片挂载后：从按钮位置/尺寸平滑长成卡片
  // 展开：先以「压缩到按钮」的静默态挂载，两帧后切到展开态，交给 CSS transition 平滑过渡
  useEffect(() => {
    if (!creating) return;
    // 与设置面板一致：先强制提交「压缩到按钮」的静默态，否则浏览器会把
    // 静默态与展开态合并成一帧，transition 直接没有起点（表现为瞬间出现）
    if (cardRef.current) void cardRef.current.offsetWidth;
    let r2 = 0;
    const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setCardOpen(true)); });
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
  }, [creating]);

  // 展开：挂载后一帧再置 open，让 CSS transition 从「压缩到按钮」的静默态开始
  useEffect(() => {
    if (!creating) { setCardOpen(false); return; }   // 关闭时复位，保证下次从按钮尺寸起步
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [creating]);

  // 收起：先反向过渡回按钮尺寸，过渡结束再卸载（按钮本来就在流里，卸载瞬间正好接上）
  const closeMorph = () => {
    setClosing(true);
    setCardOpen(false);      // 让 .open 撤掉，尺寸/位置过渡反向
    setTimeout(() => {
      setCreating(false);
      setClosing(false);
    }, 420);
  };

  const create = async () => {
    if (!name.trim()) { setMsg("先给团队起个名字"); return; }
    const isAuto = organize === "auto";
    // auto：团队里只放负责人，其他成员由负责人规划时按项目拉；
    // manual：成员 = 选中的人 + 各自标签（后端存到 group_agents.role）。
    const members = isAuto
      ? (hostId ? [{ agentId: hostId, tag: "负责人" }] : [])
      : Object.keys(picked).map((agentId) => ({
          agentId,
          tag: String(tags[agentId] || "").trim(),
        }));
    if (!members.length) {
      setMsg(isAuto ? "先选一个负责人（其他人由他按项目拉）" : "至少选择一个 AI");
      return;
    }
    const finalHost = hostId || members[0].agentId;
    const r = await ask("createTeam", {
      name: name.trim(),
      avatar: avatar.trim() || "👥",
      prompt: prompt.trim(),
      members,
      hostAgentId: finalHost,
      testerAgentId: isAuto ? "" : (testerId || ""),
      projectSkill: skill || "",
      mode: "Work",
    });
    if (r?.data?.ok) {
      onCreated?.();
      await loadTeams();
      setMsg("团队「" + name.trim() + "」已创建");
      setName(""); setAvatar("👥"); setPrompt(""); setPicked({}); setChooseFor(null);
      setTags({}); setSkill(""); setHostId(""); setTesterId(""); setOrganize("auto");
      closeMorph();
      setTimeout(() => setMsg(""), 2400);
    } else setMsg(r?.error || r?.data?.error || "创建失败");
  };

  // 尺寸动画：卡片矩形 ↔ 按钮矩形（直接动 left/top/width/height，不用 scale）
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const cw = Math.min(620, vw * 0.86);
  const ch = Math.min(400, vh * 0.8);
  const cardRect = {
    left: Math.max(12, (vw - cw) / 2),
    top: Math.max(12, (vh - ch) / 2),
    width: cw,
    height: ch,
    borderRadius: 14,
  };
  const slotRect = btnRect || cardRect;
  const shrink = closing || !cardOpen;
  const geo = {
    position: "fixed",
    boxSizing: "border-box",
    margin: 0,
    padding: shrink ? 0 : "16px 18px",
    left: shrink ? slotRect.left : cardRect.left,
    top: shrink ? slotRect.top : cardRect.top,
    width: shrink ? slotRect.width : cardRect.width,
    height: shrink ? slotRect.height : cardRect.height,
    borderRadius: shrink ? 12 : 14,
    transition:
      "left 420ms cubic-bezier(.33,0,.2,1), top 420ms cubic-bezier(.33,0,.2,1), " +
      "width 420ms cubic-bezier(.33,0,.2,1), height 420ms cubic-bezier(.33,0,.2,1), " +
      "border-radius 420ms ease, background-color 200ms ease, box-shadow 200ms ease",
    overflow: "hidden",
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet wide" style={{ height: "min(760px, 90vh)" }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>团队（{(ownTeams || ownTeams || teams || []).length}）</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <>
            <section>
              <h4>已创建的团队</h4>
              {(() => {
                const list = ownTeams || teams || [];
                // 壳子 = 没有 workspace 且没有 templateId；是否"像团队"由身份卡决定
                // （这里过滤壳子，但**不要**过滤子团队 —— 子团队可能没有身份卡，
                //   过滤掉就会导致壳子下面少一条工作区）
                // 主团队 = 不是别人的实例
                // 以前的过滤把"已绑工作区、又不是克隆"的团队直接藏了 ——
                // 于是「团队（3）」下面只显示 1 个（2026-11-08 修复）
                // 壳子必须是"像团队"的：有成员 + 有身份卡 + 没绑工作区 + 不是克隆
                // ——空工作区(0/0)、没发卡的群聊、克隆实例都不算壳子
                // 壳子 = 没绑工作区 + 不是克隆实例 + 有成员
                // （不再要求"有身份卡"：刚建好还没发卡的团队也要能出现在这里）
                // 判定（写死，别再凭感觉加条件）：
                //   团队 = 有成员 + 不是克隆实例（2026-11-09 去身份卡后不再要求 identity）
                //   同名只留一条，优先留"没绑工作区"的那条（壳子）
                //   空工作区(成员0)、克隆实例都不算
                const hasKid = (g) =>
                  list.some(
                    (x) =>
                      x.id !== g.id &&
                      String(x.ws || "").trim() !== "" &&
                      String(x.name || "").trim() === String(g.name || "").trim(),
                  );
                const byName = new Map();
                for (const g of list) {
                  if (String(g.templateId || "").trim()) continue;
                  if ((g.members || 0) <= 0) continue;
                  // ★ 这里以前还有一条 `hasIdentity || identityCount>0 || hasKid`
                  //   身份卡已经废弃（2026-11-09 改标签→去标签），
                  //   新建的团队 identityCount=0、也没有子团队 → 被这条条件整条过滤掉，
                  //   表现就是"创建成功但列表里看不到"。现在只看"有没有成员"。
                  void hasKid;
                  const key = String(g.name || "").trim() || g.id;
                  const prev = byName.get(key);
                  // 优先保留没有 workspace 的那条（壳子）
                  if (!prev || (String(prev.ws || "").trim() && !String(g.ws || "").trim())) {
                    byName.set(key, g);
                  }
                }
                const shells = [...byName.values()];
                // 子团队 = 已经绑到工作区的克隆实例；未绑定的孤儿克隆不算（否则会出现一堆同名空子团队）
    // 子团队 = 克隆实例（templateId 指回壳子）
    // ⚠ 但历史数据里有些"直接绑定"的团队没有 templateId（早期 bindTeam 留下的），
    //   它们同样是某个团队绑到某个工作区的实例 → 按**同名 + 有工作区**兜底认回来，
    //   否则壳子下面永远显示"还没有子团队"（2026-11-08 修复）
    const kidsOf = (shell) =>
      list.filter((x) => {
        if (x.id === shell.id) return false;
        if (String(x.ws || "").trim() === "") return false;
        if (String(x.templateId || "").trim()) return x.templateId === shell.id;
        return String(x.name || "").trim() === String(shell.name || "").trim();
      });
                if (!shells.length) return <p className="hint">还没有团队 —— 点下面的「＋ 新增团队」</p>;
                return (
                  <div className="team-grid">
                    {shells.map((g) => {
                      const kids = kidsOf(g);
                      const open = !!expanded[g.id];
                      return (
                        <div className={"ws-card team-shell" + (open ? " open" : "")} key={g.id}>
                          <button
                            className="ws-card-head"
                            onClick={() => setExpanded((m) => ({ ...m, [g.id]: !m[g.id] }))}
                            title="主团队：点开管理子团队与负责人"
                          >
                            <svg
                              className={"ws-caret" + (open ? " open" : "")}
                              width="10"
                              height="10"
                              viewBox="0 0 10 10"
                              aria-hidden="true"
                            >
                              <path
                                d="M3 1.5 6.5 5 3 8.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                            <GroupAvatar members={g.avatars || []} size={20} />
                            <span className="ws-card-name" title={g.name}>{g.name}</span>
                            <span className="team-mini" title={`${g.members || 0} 人 · ${kids.length} 个子团队`}>
                              {g.members || 0}/{kids.length}
                            </span>
                            <span
                              className="sh-inline"
                              onClick={(e) => e.stopPropagation()}
                              title="这个团队的负责人（会继承给所有子团队）"
                            >
                              <span className="sh-label">负责人</span>
                              <select
                                className="sh-select"
                                value={g.host || ""}
                                onClick={(e) => e.stopPropagation()}
                                onChange={async (e) => {
                                  e.stopPropagation();
                                  const want = e.target.value;
                                  const r = await ask("saveTeam", { groupId: g.id, host: want });
                                  if (r?.error || (r?.data && r.data.ok === false)) {
                                    setMsg("保存负责人失败：" + String(r?.error || r?.data?.error || "未知原因"));
                                  } else {
                                    setMsg("负责人已更新");
                                    setTimeout(() => setMsg(""), 2000);
                                  }
                                  // ★ 必须重拉自己这份列表（2026-11-09）
                                  //   以前只调 onCreated()（父组件的 pull），
                                  //   TeamPanel 里的 ownTeams 还是旧快照 → 下拉框看起来"选了没反应"。
                                  await loadTeams();
                                  onCreated?.();
                                }}
                              >
                                <option value="">自动</option>
                                {(g.memberList || []).map((m) => (
                                  <option key={m.id} value={m.id}>{m.name}{m.role ? `（${m.role}）` : ""}</option>
                                ))}
                              </select>
                            </span>
                          </button>

                          {/* ★ 删除团队（2026-11-09）
                              以前团队卡片上**没有删除入口**，只能在「选择群聊/团队」里删，
                              用户找不到就以为"不能删团队"。这里补一个，悬停显形。 */}
                          <button
                            className="team-del"
                            title="彻底删除这个团队（含对话、工单、记忆）"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const okDel = await appConfirm(
                                `彻底删除团队「${g.name}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。`,
                              );
                              if (!okDel) return;
                              // 这里是"彻底删除团队"（团队卡片上的删除），必须用 deleteGroup：
                              // removeTeamFromWorkspace 只解绑 + 清数据，团队本身还会留在「团队」里
                              const r = await ask("deleteGroup", { groupId: g.id });
                              if (r?.error || (r?.data && r.data.ok === false)) {
                                setMsg("删除失败：" + String(r?.error || r?.data?.error || "未知原因"));
                                return;
                              }
                              setMsg("已删除团队「" + g.name + "」");
                              await loadTeams();
                              onCreated?.();
                              setTimeout(() => setMsg(""), 2400);
                            }}
                          >
                            ✕
                          </button>

                          <div className="ws-card-kids">
                            <div className="ws-card-clip">
                              <div className="ws-card-inner">
                                {kids.length ? (
                                  kids.map((k) => (
                                    <div className="side-item team-item kid-row" key={k.id}>
                                      <GroupAvatar members={k.avatars || []} size={24} />
                                      <span className="side-name">{k.name}</span>
                                      <span className="side-tag ok" title={k.ws}>
                                        {(k.ws || "").split("\\").pop() || "工作区"}
                                      </span>
                                    </div>
                                  ))
                                ) : (
                                  <p className="hint kid-empty">
                                    还没有子团队：在工作区里「选择群聊/团队」加入后会出现在这里
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              </section>
            <div className="nt-add-row">
              <p className="hint">新增团队：可以只指定一个负责人，由他按项目拉人；也可以先选好成员和角色。项目技能只发给负责人。</p>
                {/* 占位：保留按钮布局尺寸；真正的按钮由常驻元素扮演 */}
                {!creating ? (
                  <button ref={btnRef} className="ws-pick new-team-btn" onClick={startCreate}>＋ 新增团队</button>
                ) : null}
            </div>
          </>

          {creating ? createPortal((
            <div
              className={"nt-mask" + (creating ? " open" : "")}
              onClick={(e) => {
                e.stopPropagation();   // 关键：portal 的事件会沿 React 树冒泡，不拦住会把整个面板一起关掉
                if (creating) closeMorph();
              }}
            >
            <div
              className={"new-team-card" + (creating ? " open" : "") + (closing ? " closing" : "")}
              ref={cardRef}
              style={geo}
              onClick={(e) => { e.stopPropagation(); if (!creating) startCreate(); }}
            >
              {/* 静默态镜像层：缩到按钮大小时显示的是按钮外观，而不是被压扁的表单 */}
              <span className="nt-ghost" aria-hidden="true">＋ 新增团队</span>
              <div className={"nt-body" + (creating ? " on" : "")}>
              <div className="team-split">
                <div className="ts-left">
                  <label className="row">
                    <span>组队方式</span>
                    <select
                      className="sh-select"
                      value={organize}
                      onChange={(e) => {
                        const v = e.target.value;
                        setOrganize(v);
                        setMsg("");
                        // 从"只指定负责人"切回手工选人时，负责人必须也是被选中的成员
                        if (v === "manual" && hostId && !Object.prototype.hasOwnProperty.call(picked, hostId)) {
                          setHostId("");
                        }
                      }}
                      style={{ flex: 1, minWidth: 0 }}
                    >
                      <option value="auto">只指定负责人（负责人按项目拉人）</option>
                      <option value="manual">先选好成员（可填角色）</option>
                    </select>
                  </label>
                  <div className="row">
                    <span>头像</span>
                    <input type="text" value={avatar} maxLength={4} style={{ width: 64 }} onChange={(e) => setAvatar(e.target.value)} />
                  </div>
                  <label className="row">
                    <span>名称</span>
                    <input type="text" value={name} placeholder="例如：前端攻坚组" onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label className="row">
                    <span>用途</span>
                    <input type="text" value={prompt} placeholder="这个团队用来做什么 + 成员必须遵守的规矩（会发给每个成员）" onChange={(e) => setPrompt(e.target.value)} />
                  </label>
                  {/* 项目技能：单选，只发给负责人（它据此定规范、写契约） */}
                  <label className="row">
                    <span>项目技能</span>
                    <select className="sh-select" value={skill} onChange={(e) => setSkill(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                      <option value="">不指定</option>
                      {skills.map((s) => (
                        <option key={s.name} value={s.name}>{s.name}{s.desc ? ` · ${s.desc}` : ""}</option>
                      ))}
                    </select>
                  </label>
                  {/* 负责人：auto 从全部 AI 里选；manual 从已勾选的成员里挑 */}
                  <label className="row">
                    <span>负责人</span>
                    <select className="sh-select" value={hostId} onChange={(e) => setHostId(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                      <option value="">{organize === "auto" ? "选一个负责人" : "第一个成员"}</option>
                      {(organize === "auto" ? agents : agents.filter((a) => Object.prototype.hasOwnProperty.call(picked, a.id))).map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                  {organize === "auto" ? (
                    <p className="hint" style={{ margin: "2px 0 0" }}>
                      测试员：负责人拉人时把成员角色写成「测试」即可，系统会自动把它当测试员。
                    </p>
                  ) : (
                    /* 测试员：可选；不指定时跳过固定测试关卡（由负责人派的测试任务承担） */
                    <label className="row">
                      <span>测试员</span>
                      <select className="sh-select" value={testerId} onChange={(e) => setTesterId(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                        <option value="">不指定（跳过固定测试）</option>
                        {agents.filter((a) => Object.prototype.hasOwnProperty.call(picked, a.id)).map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <div className="ts-right">
                  {organize === "auto" ? (
                    <>
                      <h4>负责人按项目组队</h4>
                      <p className="hint">
                        创建后团队里只有负责人。负责人在规划时会看到本机所有 AI（含模型名），
                        按项目缺什么角色就拉谁；计划批准后自动入队并带上角色。
                      </p>
                      <p className="hint">
                        之后也能在「会话设置 → 成员角色」里改角色；身份在整个项目周期不变。
                      </p>
                    </>
                  ) : (
                    <>
                  <h4>选择 AI 成员（选中后可填标签；负责人与测试员在左边指定）</h4>
                  <div className="pick-grid vert">
                {agents.map((a) => {
                  const on = Object.prototype.hasOwnProperty.call(picked, a.id);
                  return (
                    <div className={"pick-card" + (on ? " on has-tag" : "")} key={a.id}>
                      <div className="pick-row">
                        <button
                          className="pick-main"
                          onClick={() => setPicked((p) => {
                            const n = { ...p };
                            if (on) {
                              delete n[a.id];
                              setTags((t) => {
                                const x = { ...t };
                                delete x[a.id];
                                return x;
                              });
                            } else {
                              n[a.id] = true;
                              setTags((t) => ({ ...t, [a.id]: t[a.id] || "" }));
                            }
                            return n;
                          })}
                        >
                          <Avatar name={a.name} src={a.avatar} />
                          <span className="pick-name">{a.name}</span>
                        </button>
                      </div>
                      {on ? (
                        <input
                          className="pick-tag-input"
                          value={tags[a.id] || ""}
                          maxLength={12}
                          placeholder="标签：后端 / 前端 / 测试"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            setTags((t) => ({ ...t, [a.id]: e.target.value }))
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
                {!agents.length && <p className="hint">还没有 AI</p>}
                  </div>
                    </>
                  )}
                </div>
              </div>

              <div className="row">
                <span className="hint">{msg}</span>
                <button className="ws-pick sm" onClick={closeMorph}>取消</button>
                <button className="send" onClick={create}>创建团队</button>
              </div>
              </div>
            </div>
            </div>
          ), document.body) : null}
        </div>
      </div>
    </div>
  );
}

// ── 文件图标：Trae / VS Code Material Icon Theme 风格（覆盖常见文件类型）──
