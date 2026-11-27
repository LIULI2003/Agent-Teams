/**
 * 全局待处理中心（2026-11-27，照 CrewVela InterventionCenter）
 *
 * 后端 `interventionList` 已经把三个团队的待办聚合好了（审批 / 成员提问 / 待合并），
 * 这里只做两件事：**在任何团队都看得见**（右下角常驻计数）+ **一键跳回原团队处理**。
 *
 * 为什么不在这里直接批准/回答：那些动作的副作用（唤醒整轮、重开任务、合并暂存区）
 * 都长在会话里；中心点一下应该跳过去看上下文再决定，而不是盲批。
 * 等 snooze/dismiss 有持久化存储之后再加"就地处理"。
 */
import { useCallback, useEffect, useState } from "react";
import { ask } from "../bridge.js";

const KIND_LABEL = {
  approval_required: "待批准",
  agent_input_required: "等待回复",
  merge_pending: "待合并",
  merge_blocked: "验证未过",
  retry_exhausted: "重试耗尽",
  semantic_review: "待确认收口",
  dependency_blocked: "依赖阻塞",
};

const dockStyle = {
  position: "fixed",
  right: 16,
  bottom: 16,
  zIndex: 60,
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  gap: 8,
};

const toggleStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  height: 34,
  padding: "0 14px",
  border: "1px solid #e2e8f0",
  borderRadius: 999,
  background: "#fff",
  color: "#0f172a",
  font: "inherit",
  fontSize: 13,
  cursor: "pointer",
  boxShadow: "0 8px 24px rgba(16,24,40,.12)",
};

const panelStyle = {
  width: 360,
  maxHeight: "min(60vh, 520px)",
  overflow: "auto",
  border: "1px solid #e5e7eb",
  borderRadius: 14,
  background: "#fff",
  color: "#0f172a",
  boxShadow: "0 16px 44px rgba(16,24,40,.18)",
};

/**
 * 纯展示（SSR 用例直接钉）：数据由上面轮询得到，动作只有"打开原团队"。
 */
export function InterventionList({ data, onOpenTeam, onDismiss, onClose }) {
  const items = Array.isArray(data?.items) ? data.items : [];
  return (
    <section style={panelStyle} role="dialog" aria-label="待处理">
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 14px",
          borderBottom: "1px solid #f1f5f9",
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        待处理 · {data?.total ?? items.length} 项需要决定
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭待处理"
            style={{ marginLeft: "auto", border: 0, background: "transparent", cursor: "pointer", fontSize: 13, color: "#94a3b8" }}
          >
            关闭
          </button>
        ) : null}
      </header>
      {items.length ? (
        <ul style={{ listStyle: "none", margin: 0, padding: "8px 10px 12px", display: "grid", gap: 8 }}>
          {items.map((it) => (
            <li
              key={it.fingerprint || it.id}
              style={{ padding: "8px 10px", border: "1px solid #eef2f7", borderRadius: 10, background: "#fbfcfe" }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 13 }}>
                <b style={{ fontWeight: 600 }}>{KIND_LABEL[it.kind] || "待处理"}</b>
                <span style={{ marginLeft: "auto", fontSize: 11.5, color: "#64748b" }}>{it.groupName}</span>
              </div>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "#475569" }}>{it.title}</p>
              {it.summary ? <p style={{ margin: "2px 0 0", fontSize: 11.5, color: "#94a3b8" }}>{it.summary}</p> : null}
              <button
                type="button"
                onClick={() => onOpenTeam?.(it.gid)}
                style={{
                  marginTop: 6,
                  height: 28,
                  padding: "0 10px",
                  border: "1px solid #e2e8f0",
                  borderRadius: 7,
                  background: "#fff",
                  color: "#334155",
                  font: "inherit",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                打开原团队处理
              </button>
              {it.source === "governance" && onDismiss ? (
                <button
                  type="button"
                  onClick={() => onDismiss(it, 0)}
                  style={{
                    marginTop: 6,
                    marginLeft: 8,
                    height: 28,
                    padding: "0 10px",
                    border: "1px solid #e2e8f0",
                    borderRadius: 7,
                    background: "#fff",
                    color: "#64748b",
                    font: "inherit",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  已复核
                </button>
              ) : null}
              {it.source === "governance" && onDismiss ? (
                <button
                  type="button"
                  onClick={() => onDismiss(it, 60)}
                  style={{
                    marginTop: 6,
                    marginLeft: 8,
                    height: 28,
                    padding: "0 10px",
                    border: "1px solid #e2e8f0",
                    borderRadius: 7,
                    background: "#fff",
                    color: "#64748b",
                    font: "inherit",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  暂缓 1 小时
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p style={{ margin: 0, padding: "14px", fontSize: 12.5, color: "#94a3b8" }}>没有待处理的事。</p>
      )}
    </section>
  );
}

export function InterventionCenter({ onOpenTeam }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], total: 0 });

  const load = useCallback(async () => {
    try {
      const r = await ask("interventionList", { limit: 100 }, 6000);
      if (r && r.ok !== false) setData({ items: r.items || [], total: Number(r.total) || 0 });
    } catch {
      /* 后端还没起来/老库：静默，不打扰 */
    }
  }, []);

  useEffect(() => {
    load();
    // 打开的看 4 秒一刷、收起 20 秒一刷：中心是"有活才出现"，不用高频轮询。
    const timer = setInterval(load, open ? 4000 : 20000);
    return () => clearInterval(timer);
  }, [load, open]);

  const total = Number(data.total) || 0;
  if (!open && !total) return null;

  return (
    <div style={dockStyle}>
      {open ? (
        <InterventionList
          data={data}
          onOpenTeam={onOpenTeam}
          onClose={() => setOpen(false)}
          onDismiss={async (it, snoozeMinutes = 0) => {
            await ask("interventionDismiss", { gid: it.gid, fingerprint: it.fingerprint, snoozeMinutes }, 6000);
            load();
          }}
        />
      ) : null}
      <button
        type="button"
        style={toggleStyle}
        aria-expanded={open}
        aria-label={`待处理 ${total} 项`}
        onClick={() => {
          setOpen((v) => !v);
          load();
        }}
      >
        <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: "#d97706" }} />
        待处理 {total}
      </button>
    </div>
  );
}
