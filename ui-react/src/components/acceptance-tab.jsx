/**
 * 验收标签页（2026-11-22 从 main.jsx 抽出，原 651-797 行）
 *
 * 验收清单：跑验收命令、看结果、判定通过与否。
 * 内容逐字复制，只加了 export。
 */
import { ask } from "../bridge.js";

import { useCallback, useEffect, useState } from "react";

export function AcceptanceTab({ gid, busy }) {
  const [info, setInfo] = useState(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [err, setErr] = useState("");
  const [skipBuild, setSkipBuild] = useState(false);
  const [customPort, setCustomPort] = useState("");

  const load = useCallback(async () => {
    if (!gid) return;
    try {
      const r = await ask("smokeInfo", { groupId: gid });
      if (r?.error) { setErr(r.error); return; }
      setInfo(r?.data || null);
      setErr("");
    } catch (e) {
      setErr(String(e?.message || e));
    }
  }, [gid]);

  useEffect(() => { load(); }, [load]);

  const runWith = async (opts = {}) => {
    if (running || !gid) return;
    setRunning(true);
    setErr("");
    setResult(null);
    try {
      const r = await ask("smokeRun", {
        groupId: gid,
        skipBuild: opts.skipBuild === true,
        port: opts.port ? Number(opts.port) : undefined,
      });
      if (r?.error) setErr(r.error);
      else setResult(r?.data || null);
    } catch (e) {
      setErr(String(e?.message || e));
    }
    setRunning(false);
  };
  const run = () => runWith({ skipBuild, port: customPort ? Number(customPort) : undefined });

  const pass = result?.ok === true;
  const seconds = result ? Math.round((result.ms || 0) / 100) / 10 : 0;
  return (
    <div className="ac-tab">
      <div className="ac-head">
        <div className="ac-meta">
          <span className="ac-stack">{info?.stack || "…"}</span>
          <span className="ac-kv">端口 <b>{info?.port || "—"}</b></span>
          <span className="ac-kv">探针 <b>{info?.probes ?? "—"}</b></span>
          <span className={"ac-recipe" + (info?.custom ? " custom" : "")}>
            {info?.custom ? "项目自带配方" : "自动探测"} · <code>{info?.recipePath || ".agentteams/test.json"}</code>
          </span>
        </div>
        <div className="ac-acts">
          <button className="ac-btn" onClick={load} disabled={running}>重新探测</button>
          <button className="ac-btn primary" onClick={run} disabled={running || !gid}>
            {running ? "验收中…" : "运行验收"}
          </button>
        </div>
      </div>

      {/* 快捷命令：Orca 那种一键命令（构建+验收 / 仅探针 / 自定义端口） */}
      <div className="ac-actions">
        <button className="ac-btn" onClick={() => runWith({})} disabled={running} title="先构建再起服务打探针">
          构建 + 验收
        </button>
        <button className="ac-btn" onClick={() => runWith({ skipBuild: true })} disabled={running} title="跳过 build，直接起服务打探针">
          仅探针（跳过构建）
        </button>
        <label className="ac-port">
          端口
          <input
            value={customPort}
            placeholder={info?.port ? String(info.port) : "自动"}
            onChange={(e) => setCustomPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
          />
        </label>
      </div>

      <p className="ac-hint">
        起服务 → 等端口（硬超时 60s）→ 逐个探针打接口 → 杀进程 → 结果写{" "}
        <code>tests/last-run.json</code> / <code>tests/last-run.log</code>。
        {info?.start ? <> 启动命令：<code>{info.start}</code></> : null}
        {busy ? <em>（当前有任务在跑，验收会和它抢端口，建议空闲时跑）</em> : null}
      </p>

      {err ? <p className="ac-err">{err}</p> : null}

      {result ? (
        <>
          <div className={"ac-verdict " + (pass ? "ok" : "bad")}>
            <b>{pass ? "通过" : "不通过"}</b>
            <span>{(result.probes || []).length} 个探针 · {seconds}s</span>
            {result.error ? <em>{result.error}</em> : null}
          </div>

          {/* 端口行：起服务成功就给出"打开 / 复制"，Orca 的端口面板思路 */}
          {result.started && result.port ? (
            <div className="ac-port-open">
              <span>服务端口 <b>{result.port}</b></span>
              <a href={`http://127.0.0.1:${result.port}`} target="_blank" rel="noreferrer">打开</a>
              <button onClick={() => navigator.clipboard?.writeText(`http://127.0.0.1:${result.port}`)}>复制地址</button>
              <em>（验收跑完已停掉进程；要常驻请用「运行」页签）</em>
            </div>
          ) : null}

          <div className="ac-sec">步骤</div>
          <div className="ac-rows">
            {(result.steps || []).map((s, i) => (
              <div className={"ac-row" + (s.ok ? " ok" : " bad")} key={"s" + i}>
                <i>{s.ok ? "✓" : "✕"}</i>
                <b>{s.name}</b>
                <span>{s.ms}ms</span>
                {s.output ? <em title={s.output}>{String(s.output).split("\n").slice(-1)[0].slice(0, 90)}</em> : null}
              </div>
            ))}
          </div>

          {/* checks 面板：探针结果画成 CI 检查列表（✓/✗ + 名称 + 状态码 + 耗时） */}
          <div className="ac-sec">探针（checks）</div>
          <div className="ac-checks">
            {(result.probes || []).map((p, i) => (
              <div className={"ac-check" + (p.ok ? " ok" : " bad")} key={"c" + i}>
                <span className="ac-check-ic">{p.ok ? "✓" : "✗"}</span>
                <code className="ac-check-name">{p.method} {p.path}</code>
                <span className="ac-check-status">{p.status}</span>
                <span className="ac-check-ms">{p.ms}ms</span>
                <span className="ac-check-expect">期望 {p.expect}</span>
                {p.detail ? <em className="ac-check-detail" title={p.detail}>{p.detail}</em> : null}
              </div>
            ))}
          </div>

          <div className="ac-log">
            报告 <code>{result.reportPath}</code> · 日志 <code>{result.logPath}</code>
          </div>
        </>
      ) : null}

      {!result && !running && info && !info.port ? (
        <p className="ac-err">没识别到可测的栈：在工作区根目录放一个 <code>.agentteams/test.json</code>（start / port / probes）。</p>
      ) : null}
    </div>
  );
}
