/**
 * 群组设置面板（2026-11-22 从 main.jsx 抽出，原 5239-5434 行）
 *
 * 群聊模式的成员与模式设置。
 * 内容逐字复制，只加了 export。
 */
import { useEffect, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { Avatar } from "./avatar.jsx";

export function GroupPanel({ onClose, onSaved, groupId }) {
  const [cfg, setCfg] = useState(null);
  const [draft, setDraft] = useState(null);
  const [msg, setMsg] = useState("");

  const [cards, setCards] = useState([]);
  const [roles, setRoles] = useState({});
  // 随时加人（2026-11-26）：不必等下一次规划轮
  const [newMemberId, setNewMemberId] = useState("");
  const [newRole, setNewRole] = useState("");

  useEffect(() => {
    ask("groupSettings").then((r) => {
      if (r?.data) {
        setCfg(r.data);
        setRoles(Object.fromEntries(((r.data.members || []).map((x) => [x.id, x.role || ""]))));
        setDraft({
          name: r.data.name,
          description: r.data.description,
          systemPrompt: r.data.systemPrompt,
          members: (r.data.members || []).map((x) => x.id),
          avatar: r.data.avatar || "",
          mode: r.data.mode || "Parallel",
          host: r.data.host || "",
        });
      }
    });
  }, []);

  const toggle = (id) => {
    setDraft((d) => {
      const has = d.members.includes(id);
      return { ...d, members: has ? d.members.filter((x) => x !== id) : [...d.members, id] };
    });
  };

  useEffect(() => {
    ask("team").then((r) => {
      const raw = r?.data?.cards || [];
      setCards(raw.map((c) => ({ id: c.Id || c.id, name: c.Name || c.name || "未命名", prompt: c.Prompt || c.prompt || "" })));
    });
  }, []);

  const save = async () => {
    await ask("saveGroup", {
      name: draft.name,
      description: draft.description,
      systemPrompt: draft.systemPrompt,
      members: draft.members,
      mode: draft.mode,
      hostAgentId: draft.host || "",
      avatar: draft.avatar || "",
    });
    setMsg("已保存");
    setTimeout(() => setMsg(""), 1200);
    onSaved?.();
  };

  const delTeam = async () => {
    const id = groupId || cfg?.id
    if (!id) return
    const nm = String(draft?.name || cfg?.name || "这个团队")
    if (
      !(await appConfirm(
        `彻底删除团队「${nm}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。\n（工作区本身不会删，只会少一个团队）`,
      ))
    )
      return
    const r = await ask("deleteGroup", { groupId: id })
    if (r?.error || (r?.data && r.data.ok === false)) {
      setMsg("删除失败：" + String(r?.error || r?.data?.error || "未知原因"))
      return
    }
    onSaved?.()
    onClose?.()
  }

  const saveRoles = async () => {
    const r = await ask("saveTeam", { groupId: cfg?.id, roles });
    if (r?.error || (r?.data && r.data.ok === false)) {
      setMsg("保存角色失败：" + String(r?.error || r?.data?.error || "未知原因"));
      return;
    }
    setMsg("角色已保存");
    onSaved?.();
    setTimeout(() => setMsg(""), 1800);
  };

  const readonly = cfg?.kind === "work";

  const memberIds = new Set((cfg?.members || []).map((m) => m.id));
  const addable = (cfg?.available || []).filter((a) => !memberIds.has(a.id));

  const addMember = async () => {
    if (!newMemberId) { setMsg("先选一个 AI"); return; }
    const r = await ask("recruitMember", {
      groupId: groupId || cfg?.id,
      agentId: newMemberId,
      role: newRole.trim(),
    });
    if (r?.error || (r?.data && r.data.ok === false)) {
      setMsg("添加失败：" + String(r?.error || r?.data?.error || "未知原因"));
      return;
    }
    // 重拉一次设置：成员列表、可选 AI、角色都要同步
    const g = await ask("groupSettings");
    if (g?.data) {
      setCfg(g.data);
      setRoles(Object.fromEntries(((g.data.members || []).map((x) => [x.id, x.role || ""]))));
      setDraft((d) => (d ? { ...d, members: (g.data.members || []).map((x) => x.id) } : d));
    }
    setMsg(r?.data?.added === false ? "这个 AI 已在团队里，角色已更新" : "已添加成员");
    setNewMemberId("");
    setNewRole("");
    onSaved?.();
    setTimeout(() => setMsg(""), 2000);
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>会话设置{cfg?.name ? " · " + cfg.name : ""}</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>

        {!draft ? (
          <div className="empty">读取中…</div>
        ) : (
          <div className="sheet-body">
            {readonly ? (
              <p className="hint">工作区会话的名称与成员跟随源群，这里只能改共享提示与成员角色。</p>
            ) : null}

            <label className="row">
              <span>工作模式</span>
              <select
                value={draft.mode || "Parallel"}
                onChange={(e) => setDraft({ ...draft, mode: e.target.value })}
              >
                <option value="Parallel">并行 —— 每个 AI 同时答，最快</option>
                <option value="Sequential">串行 —— 一个接一个答，后者能看到前者</option>
                <option value="Host">主持人 —— 成员答完，负责人汇总</option>
                <option value="Team">团队 —— 负责人先出计划，成员按计划执行</option>
                <option value="Work">工作 —— 负责人拆任务派活，最后收口</option>
              </select>
            </label>

            {draft.mode === "Host" || draft.mode === "Team" ? (
              <label className="row">
                <span>负责人</span>
                <select
                  value={draft.host || ""}
                  onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                >
                  <option value="">（默认第一个成员）</option>
                  {(cfg?.available || [])
                    .filter((a) => (draft.members || []).includes(a.id))
                    .map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                </select>
              </label>
            ) : null}

            <label className="row">
              <span>头像</span>
              <input
                type="text"
                value={draft.avatar || ""}
                disabled={readonly}
                placeholder="emoji / 图片 URL / data:image"
                onChange={(e) => setDraft({ ...draft, avatar: e.target.value })}
              />
            </label>

            <label className="row">
              <span>名称</span>
              <input
                type="text"
                value={draft.name}
                disabled={readonly}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>

            <label className="row">
              <span>描述</span>
              <input
                type="text"
                value={draft.description || ""}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>

            <section>
              <h4>群共享提示（拼到每个成员上下文）</h4>
              <textarea
                className="prompt-area"
                value={draft.systemPrompt || ""}
                placeholder="例如：回答尽量给出可执行步骤；涉及代码时给出完整文件路径。"
                onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
              />
            </section>

            <section>
              <h4>成员（{(draft.members || []).length}）</h4>
              <div className="member-picker">
                {(cfg?.available || []).map((a) => (
                  <label className="pick" key={a.id}>
                    <input
                      type="checkbox"
                      checked={draft.members.includes(a.id)}
                      disabled={readonly}
                      onChange={() => toggle(a.id)}
                    />
                    {a.name}
                  </label>
                ))}
                {(!cfg?.available || cfg.available.length === 0) && (
                  <span className="hint">还没有 AI</span>
                )}
              </div>
            </section>

            <section>
              <h4>添加成员（随时拉人）</h4>
              <div className="row">
                <select
                  className="sh-select"
                  value={newMemberId}
                  onChange={(e) => setNewMemberId(e.target.value)}
                  style={{ flex: 1, minWidth: 0 }}
                >
                  <option value="">选一个 AI</option>
                  {addable.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newRole}
                  maxLength={20}
                  placeholder="角色：前端 / 后端 / 测试"
                  style={{ width: 150 }}
                  onChange={(e) => setNewRole(e.target.value)}
                />
                <button className="ws-pick sm" onClick={addMember}>添加</button>
              </div>
              {!addable.length ? <p className="hint">本机 AI 都已在团队里</p> : null}
              <p className="hint">添加后立即生效；下一次派活或委派就能用他。角色含「测试」会自动接测试关卡。</p>
            </section>

            <section>
              <h4>成员角色（整个项目周期不变）</h4>
              {(cfg?.members || []).length ? (
                <div>
                  {cfg.members.map((m) => (
                    <label className="row" key={m.id}>
                      <span>
                        {m.name}
                        {cfg.host === m.id ? "（负责人）" : ""}
                      </span>
                      <input
                        type="text"
                        value={roles[m.id] || ""}
                        maxLength={20}
                        placeholder="后端 / 前端 / 测试…"
                        onChange={(e) => setRoles({ ...roles, [m.id]: e.target.value })}
                      />
                    </label>
                  ))}
                  <button className="ws-pick sm" onClick={saveRoles}>保存角色</button>
                </div>
              ) : (
                <p className="hint">还没有成员</p>
              )}
            </section>

            <div className="row">
              <span className="hint">{msg}</span>
              <button className="send ghost del-team" onClick={delTeam}>删除团队</button>
              <button className="send" onClick={save}>保存</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


/** 群聊选择弹窗：从工作区卡片直接点选群聊（点选即完成，无需跳转页签） */
