/**
 * 身份卡管理面板（2026-11-22 从 main.jsx 抽出，原 4571-5141 行）
 *
 * 成员身份卡（负责人 / 后端 / 前端 / 测试）的增删改，含模板与技能。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";

export function IdentityPanel({ onClose, onRefresh }) {
  const [zoomCard, setZoomCard] = useState(null);   // 原地展开的卡片
  const [zoomOpen, setZoomOpen] = useState(false);  // 两段式：先出现在原位，再放大
  const [zoomRule, setZoomRule] = useState("");     // 卡片里直接改的规则文档
  const [zoomSkill, setZoomSkill] = useState("");   // 卡片里直接改的 skill 列表
  const [zoomRect, setZoomRect] = useState(null);   // 动画起点（卡片矩形）
  const [refreshing, setRefreshing] = useState(false);
        const [refreshingSkill, setRefreshingSkill] = useState(false); // 正在从磁盘刷新（按钮图标转圈）
  const [syncMsg, setSyncMsg] = useState("");
  const [cards, setCards] = useState([]);
  const [name, setName] = useState("");
  const [rules, setRules] = useState("");   // 规则文档内容
  const [docNames, setDocNames] = useState([]);  // 已导入的规则文档文件名
  const [skill, setSkill] = useState("");       // 手动输入/已选 skill（逗号分隔）
  const [localSkills, setLocalSkills] = useState([]); // 本机扫描到的 skill
  const [msg, setMsg] = useState("");
  const [editing, setEditing] = useState(null);        // 正在编辑的身份卡（null=新建）

  // 与「新建团队」完全同款的一套：按钮 → 卡片 → 按钮
  const [creating, setCreating] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [btnRect, setBtnRect] = useState(null);
  const btnRef = useRef(null);
  const cardRef = useRef(null);

  const load = useCallback(async () => {
    const r = await ask("identityCards");
    const raw = r?.data?.items || [];
    setCards(raw.map((x) => ({ id: x.Id || x.id, name: x.Name || x.name || "未命名", prompt: x.Prompt || x.prompt || "" })));
  }, []);
  useEffect(() => { load(); }, [load]);

  const loadSkills = async () => {
    try {
      const list = await window.agentTeams?.skills?.list?.([]);
      const arr = Array.isArray(list) ? list : [];
      setLocalSkills(arr);
      return arr;
    } catch {
      setLocalSkills([]);
      return [];
    }
  };

  // 重新扫描 skill（新放进目录的、刚导入的，点一下就能看到）
  const refreshSkills = async () => {
    const arr = await loadSkills();
    setMsg("已刷新：" + arr.length + " 个 skill");
    setTimeout(() => setMsg(""), 2000);
  };

  // 把已存的设定拆回「规则文档 / Skill」，供编辑时回填
  const parseCardPrompt = (raw) => {
    const text = String(raw || "");
    const skills = [...text.matchAll(/## Skill: ([^\n]+)/g)].map((m) => m[1].trim());
    const m = text.match(/## 规则文档\n([\s\S]*?)(?=\n## Skill: |$)/);
    if (m) return { rules: m[1].trim(), skill: skills.join(", ") };
    if (skills.length) return { rules: "", skill: skills.join(", ") };
    return { rules: text.trim(), skill: "" };
  };

  const startEdit = (card) => {
    const parsed = parseCardPrompt(card.prompt);
    setEditing(card);
    setName(card.name);
    setRules(parsed.rules);
    setDocNames(parsed.rules ? ["已有规则文档"] : []);
    setSkill(parsed.skill);
    setMsg("");
    loadSkills();
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };

  const startCreate = () => {
    setEditing(null);
    setName(""); setRules(""); setDocNames([]); setSkill(""); setMsg("");
    loadSkills();
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };
  useEffect(() => {
    if (!creating) { setCardOpen(false); return; }
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [creating]);
  const closeMorph = () => {
    setClosing(true);
    setCardOpen(false);
    setTimeout(() => { setCreating(false); setClosing(false); }, 420);
  };

  // 导入文本文件到某个字段（规则文档 / skill）
  const importInto = async (kind) => {
    const fsApi = window.agentTeams?.fs;
    if (!fsApi?.pickFile) { setMsg("当前环境不支持选文件"); return; }
    const paths = await fsApi.pickFile({ multi: kind === "skill" });
    if (!paths || !paths.length) return;
    for (const p of paths) {
      const r = await fsApi.readText(p);
      if (!r?.ok) { setMsg(r?.error || "读取失败"); return; }
      if (kind === "rules") {
        setRules((prev) => (prev ? prev + "\n\n" : "") + r.text.trim());
        setDocNames((prev) => (prev.includes(r.name) ? prev : [...prev, r.name]));
      } else {
        // skill：把一个文件当作一个 skill 名（取文件名去扩展名），追加到逗号列表
        const base = String(r.name || p).replace(/\.[^.]+$/, "");
        setSkill((prev) => {
          const items = prev.split(",").map((x) => x.trim()).filter(Boolean);
          if (!items.includes(base)) items.push(base);
          return items.join(", ");
        });
      }
    }
    setMsg("已导入 " + paths.length + " 个文件");
    setTimeout(() => setMsg(""), 1500);
  };

  // 从任意位置导入 skill 文件：自动建成 ~/.dsh/skills/<name>/SKILL.md
  const importSkill = async () => {
    const fsApi = window.agentTeams?.fs;
    const skApi = window.agentTeams?.skills;
    if (!fsApi?.pickFile || !skApi?.importFiles) { setMsg("当前环境不支持导入 skill"); return; }
    const paths = await fsApi.pickFile({ multi: true });
    if (!paths || !paths.length) return;
    const res = await skApi.importFiles(paths);
    const ok = (res || []).filter((x) => x.ok).map((x) => x.name);
    const bad = (res || []).filter((x) => !x.ok);
    await loadSkills();
    if (ok.length) {
      setSkill((prev) => {
        const items = prev.split(",").map((x) => x.trim()).filter(Boolean);
        ok.forEach((n) => { if (!items.includes(n)) items.push(n); });
        return items.join(", ");
      });
    }
    setMsg(ok.length ? "已导入：" + ok.join("、") + (bad.length ? `（${bad.length} 个失败）` : "") : "导入失败：" + (bad[0]?.error || "未知错误"));
    setTimeout(() => setMsg(""), 2500);
  };

  const create = async () => {
    if (!name.trim()) { setMsg("先给身份卡起个名字"); return; }
    // 一张卡 = 规则文档 + 每个选中 skill 的完整 SKILL.md 正文（不截断）
    const names = skill.split(",").map((x) => x.trim()).filter(Boolean);
    const blocks = [];
    if (rules.trim()) blocks.push("## 规则文档\n" + rules.trim());
    for (const n of names) {
      const meta = localSkills.find((x) => x.name === n);
      let body = "";
      if (meta?.path) {
        const r = await window.agentTeams?.fs?.readText?.(meta.path);
        body = r?.ok ? r.text.trim() : "";
      }
      blocks.push(body ? "## Skill: " + n + "\n" + body : "## Skill: " + n);
    }
    const composed = blocks.join("\n\n");
    if (editing) {
      await ask("saveCard", { cardId: editing.id, name: name.trim(), prompt: composed });
    } else {
      await ask("saveCard", { name: name.trim(), prompt: composed });
    }
    setName(""); setRules(""); setDocNames([]); setSkill(""); setMsg(""); setEditing(null);
    closeMorph();
    load();
  };
  const del = async (id) => {
    if (!(await appConfirm("删除这张身份卡？"))) return;
    await ask("deleteCard", { cardId: id });
    load();
  };

  // 规则文档 / SKILL.md 在磁盘上改过后，点一下把这卡重新读一遍（并回填编辑框）
  const refreshCard = async (c, setRule, setSkill) => {
    try {
      const r = await ask("refreshCard", { cardId: c.id });
      const d = r?.data || {};
      const kb = d.bytes ? `（${Math.round(d.bytes / 1024)} KB）` : "";
      const fresh = await ask("identityCards");
      const hit = (fresh?.data?.items || []).find((x) => (x.Id || x.id) === c.id);
      if (hit && setRule) {
        const p = String(hit.Prompt || hit.prompt || "");
        const rm = p.match(/##\s*规则文档\n([\s\S]*?)(?=\n##\s*Skill:|$)/);
        const sm = p.match(/##\s*Skill:\s*([^\n]+)/);
        setRule((rm ? rm[1] : p).trim());
        if (setSkill) setSkill(sm ? sm[1].trim() : "");
      }
      setMsg(`已从磁盘重新读取「${c.name}」的规则与 Skill${kb}`);
      await load();
    } catch (e) {
      setMsg("刷新失败：" + String(e?.message || e).slice(0, 120));
    }
  };

  // 卡名 → 桌面规则文档文件名（和 backend refreshCard 的映射保持一致）
  const RULE_FILE_OF = {
    后端: "java-springboot-backend.md",
    前端: "vue-frontend.md",
    测试: "springboot-vue-testing.md",
    负责人: "springboot-vue-lead.md",
  };

  // 几何：按钮矩形 ↔ 居中的卡片矩形
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const cw = Math.min(560, vw * 0.86);
  const ch = Math.min(420, vh * 0.8);
  const cardRect = {
    left: Math.max(12, (vw - cw) / 2),
    top: Math.max(12, (vh - ch) / 2),
    width: cw,
    height: ch,
  };
  const shrink = closing || !cardOpen;
  const from = btnRect || cardRect;
  const geo = {
    position: "fixed",
    boxSizing: "border-box",
    margin: 0,
    padding: shrink ? 0 : "18px 20px",
    left: shrink ? from.left : cardRect.left,
    top: shrink ? from.top : cardRect.top,
    width: shrink ? from.width : cardRect.width,
    height: shrink ? from.height : cardRect.height,
    borderRadius: shrink ? 12 : 14,
    zIndex: 80,
    overflow: "hidden",
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet wide" style={{ height: "min(680px, 86vh)" }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>身份库（{cards.length}）</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <section>
            <h4>现有身份卡</h4>
            {cards.length ? (
              <div className="id-grid">
                {cards.map((c) => (
                  <div
                    className={"id-card id-card-edit" + (zoomCard && zoomCard.id === c.id ? " is-zoom-src" : "")}
                    key={c.id}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setZoomRect({ left: r.left, top: r.top, width: r.width, height: r.height });
                      setZoomOpen(false);
                      setZoomCard(c);
                      {
                        const p = String(c.prompt || "");
                        const rm = p.match(/##\s*规则文档\n([\s\S]*?)(?=\n##\s*Skill:|$)/);
                        const sm = p.match(/##\s*Skill:\s*([^\n]+)/);
                        setZoomRule((rm ? rm[1] : p).trim());
                        setZoomSkill(sm ? sm[1].trim() : "");
                      }
                      // 展开后要能点 skill 胶囊 → 确保已扫描本机 skill
                      if (!localSkills.length) refreshSkills();
                      requestAnimationFrame(() => setZoomOpen(true));
                    }}
                    title="点击展开：规则文档 / Skill"
                  >
                    <span className="id-name">{c.name}</span>
                    <span className="id-skill">
                      {(() => {
                        const m = String(c.prompt || "").match(/##\s*Skill:\s*([^\n]+)/);
                        return m ? m[1].trim() : (c.prompt ? "有规则" : "空卡");
                      })()}
                    </span>
                    <button
                      className="id-del"
                      onClick={(e) => { e.stopPropagation(); del(c.id); }}
                      title="删除这张卡"
                    >✕</button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="hint">还没有身份卡 —— 点下面的「＋ 新建身份」</p>
            )}
          </section>

          <div className="nt-add-row">
            <p className="hint">身份卡在这里统一管理；团队里只负责给成员选卡</p>
            {!creating ? (
              <button ref={btnRef} className="ws-pick new-team-btn" onClick={startCreate}>＋ 新建身份</button>
            ) : null}
          </div>
        </div>
      </div>

      {zoomCard ? createPortal((
        <div
          className="idz-mask"
          onClick={(e) => {
            e.stopPropagation();          // 关键：portal 事件会沿 React 树冒泡，不拦住会把身份库一起关掉
            setZoomOpen(false);
            setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
          }}
        >
          <div
            className={"idz-card" + (zoomOpen ? " open" : " closing")}
            style={(() => {
              const vw = window.innerWidth, vh = window.innerHeight;
              const w = Math.min(470, vw - 40);
              const h = Math.min(392, vh - 40);
              // 原地向外放大：以被点卡片的中心为锚点，向四周撑开（不是飞到屏幕正中）
              const from = zoomRect || { left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h };
              const cx = from.left + from.width / 2;
              const cy = from.top + from.height / 2;
              const left = Math.max(12, Math.min(vw - w - 12, cx - w / 2));
              const top = Math.max(12, Math.min(vh - h - 12, cy - h / 2));
              const target = { left, top, width: w, height: h };
              const shrunk = !zoomRect || !zoomOpen;
              return {
                position: "fixed",
                left: shrunk ? from.left : target.left,
                top: shrunk ? from.top : target.top,
                width: shrunk ? from.width : target.width,
                height: shrunk ? from.height : target.height,
                padding: shrunk ? 0 : 18,
                borderRadius: shrunk ? 14 : 16,
              };
            })()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="idz-head">
              <span className="idz-name">{zoomCard.name}</span>
              <button
                className="idz-x"
                onClick={(e) => { e.stopPropagation(); setZoomOpen(false); setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440); }}
              >✕</button>
            </div>
            <div className="idz-field">
              <span className="idz-k">规则文档</span>
              {/* 规则文档以"文件"的形式呈现：文件名 + 大小，右边是刷新 */}
              <div className="idz-file">
                <span className="idz-file-ico" aria-hidden="true">📄</span>
                <span className="idz-file-name">
                  {RULE_FILE_OF[zoomCard.name] || `${zoomCard.name}.md`}
                </span>
                <span className="idz-file-size">
                  {zoomRule.trim() ? `${(zoomRule.trim().length / 1024).toFixed(1)} KB` : "空文件"}
                </span>
                <button
                  className={"idz-file-refresh" + (refreshing ? " busy" : "")}
                  title="规则文档改过了？点一下从磁盘重新读取"
                  disabled={refreshing}
                  onClick={async () => {
                    // 刷新本身几十毫秒就完了，让圈至少转够 600ms，眼睛才看得见"动了一下"
                    const t0 = Date.now();
                    setRefreshing(true);
                    try {
                      await refreshCard(zoomCard, setZoomRule, setZoomSkill);
                    } finally {
                      const rest = 600 - (Date.now() - t0);
                      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
                      setRefreshing(false);
                    }
                  }}
                >
                  <span className="idz-spin" aria-hidden="true">↻</span>
                  {refreshing ? "刷新中…" : "刷新"}
                </button>
              </div>
              <textarea
                className="idz-rule-input"
                value={zoomRule}
                onChange={(e) => setZoomRule(e.target.value)}
                placeholder="粘贴或输入这个身份的规则文档"
                rows={5}
              />
            </div>
            <div className="idz-field">
              <span className="idz-k">Skill</span>
              <div className="idz-skill-row">
                <input
                  className="idz-skill-input"
                  value={zoomSkill}
                  onChange={(e) => setZoomSkill(e.target.value)}
                  placeholder="逗号分隔，如 springboot-backend"
                />
                <button
                  className={"idz-file-refresh" + (refreshingSkill ? " busy" : "")}
                  title="SKILL.md 改过了？点一下从磁盘重新读取（只刷新 Skill，不动你正在改的规则文档）"
                  disabled={refreshingSkill}
                  onClick={async () => {
                    const t0 = Date.now();
                    setRefreshingSkill(true);
                    try {
                      const names = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                      let bodies = "";
                      for (const n of names) {
                        const hit = localSkills.find((x) => x.name === n);
                        if (!hit?.path) continue;
                        try {
                          const rd = await window.agentTeams.fs.readText(hit.path);
                      const txt = typeof rd === "string" ? rd : (rd && rd.text) || "";
                          const body = String(txt || "").replace(/^---[\s\S]*?---\s*/, "").trim();
                          if (body) bodies += `\n\n### ${n}\n${body}`;
                        } catch (e) {}
                      }
                      const prompt =
                        `## 规则文档\n${zoomRule.trim()}\n\n## Skill: ${names.join(", ") || "(无)"}${bodies}`;
                      await ask("saveCard", { cardId: zoomCard.id, name: zoomCard.name, prompt });
                      onRefresh?.();
                    } finally {
                      const rest = 600 - (Date.now() - t0);
                      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
                      setRefreshingSkill(false);
                    }
                  }}
                >
                  <span className="idz-spin" aria-hidden="true">↻</span>
                  {refreshingSkill ? "刷新中…" : "刷新"}
                </button>
              </div>
            </div>
            <div className="idz-chips">
              {localSkills.map((sk) => {
                const on = zoomSkill.split(",").map((x) => x.trim()).includes(sk.name);
                return (
                  <button
                    key={sk.name}
                    className={"id-skill" + (on ? " on" : "")}
                    onClick={() => {
                      const items = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                      setZoomSkill((on ? items.filter((x) => x !== sk.name) : [...items, sk.name]).join(", "));
                    }}
                  >{sk.name}</button>
                );
              })}
            </div>
            <div className="idz-acts">
              <button
                className="ws-pick sm"
                onClick={async () => {
                  const names = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                  let bodies = "";
                  for (const n of names) {
                    const hit = localSkills.find((x) => x.name === n);
                    if (!hit?.path) continue;
                    try {
                      const rd = await window.agentTeams.fs.readText(hit.path);
                      const txt = typeof rd === "string" ? rd : (rd && rd.text) || "";
                      const body = String(txt || "").replace(/^---[\s\S]*?---\s*/, "").trim();
                      if (body) bodies += `\n\n### ${n}\n${body}`;
                    } catch (e) {}
                  }
                  const prompt =
                    `## 规则文档\n${zoomRule.trim()}\n\n## Skill: ${names.join(", ") || "(无)"}${bodies}`;
                  await ask("saveCard", { cardId: zoomCard.id, name: zoomCard.name, prompt });
                  onRefresh?.();
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                }}
              >
                保存
              </button>
              <button
                className="ws-pick sm"
                onClick={() => {
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                }}
              >
                取消
              </button>
              <button
                className="ws-pick sm del"
                onClick={async () => {
                  const c = zoomCard;
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                  await del(c.id);
                }}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      ), document.body) : null}

      {creating ? createPortal((
        <div
          className="nt-mask open"
          onClick={(e) => {
            e.stopPropagation();   // 同上：只让卡片缩回，不关闭身份库面板
            closeMorph();
          }}
        >
          <div
            ref={cardRef}
            className={"new-team-card" + (cardOpen ? " open" : "") + (closing ? " closing" : "")}
            style={geo}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="nt-ghost" aria-hidden="true">＋ 新建身份</span>
            <div className={"nt-body" + (cardOpen ? " on" : "")}>
              <div className="id-form">
                <div className="row">
                  <span>名称</span>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：前端架构师" />
                </div>
                <div className="row id-form-body">
                  <span>规则文档</span>
                  <div className="id-doc-wrap">
                    <button className="id-import" onClick={() => importInto("rules")}>
                      {editing ? "导入替换" : "导入文档"}
                    </button>
                    {editing && rules ? (
                      <pre className="id-doc-preview" title="当前规则文档内容">{rules}</pre>
                    ) : null}
                    <div className="id-doc-list">
                      {docNames.length ? docNames.map((n) => (
                        <span className="id-doc" key={n}>📄 {n}</span>
                      )) : <span className="hint">还没导入（支持 .md / .txt 等文本）</span>}
                    </div>
                  </div>
                </div>
                <div className="row id-form-body">
                  <span>Skill</span>
                  <div className="id-skill-box">
                    <div className="id-skill-top">
                      <input
                        type="text"
                        value={skill}
                        onChange={(e) => setSkill(e.target.value)}
                        placeholder="可选：点下面的本机 skill，或手动输入逗号分隔的名字"
                      />
                      <button className="id-import" onClick={importSkill} title="从本机导入 SKILL.md">导入 Skill</button>
                      <button className="id-import id-refresh" onClick={refreshSkills} title="重新扫描 skill 目录">刷新</button>
                    </div>
                    <div className="id-skill-list">
                      {localSkills.length ? localSkills.map((sk) => {
                        const on = skill.split(",").map((x) => x.trim()).includes(sk.name);
                        return (
                          <button
                            key={sk.name}
                            className={"id-skill" + (on ? " on" : "")}
                            title={sk.description || sk.path}
                            onClick={() => {
                              const items = skill.split(",").map((x) => x.trim()).filter(Boolean);
                              const next = on ? items.filter((x) => x !== sk.name) : [...items, sk.name];
                              setSkill(next.join(", "));
                            }}
                          >{sk.name}</button>
                        );
                      }) : <span className="hint">本机没有扫描到 skill（~/.dsh/skills 等目录）</span>}
                    </div>
                  </div>
                </div>
                <div className="id-form-actions">
                  <span className="hint">{msg}</span>
                  <button className="ws-pick" onClick={closeMorph}>取消</button>
                  <button className="send" onClick={create}>{editing ? "保存修改" : "保存"}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ), document.body) : null}
    </div>
  );
}

/** 新建团队（工作区快捷入口）：名称 / 头像 / 用途 / 成员（去身份卡，2026-11-09） */
