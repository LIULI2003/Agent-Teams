/**
 * UI 设计简报与方向选择。
 *
 * 数据真源是后端 uiDesignBrief / uiDesignDirections：页面、路由、字段和来源
 * 都从任务计划 + 仓库扫描 + 接口契约生成；模型失败才回退为「草稿推断」。
 * 首屏是「左功能地图 + 中三套方向」，组件素材收进抽屉，底部确认栏固定。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import {
  DEFAULT_UI_LIBRARY_SETTINGS,
  designImplementationPrompt,
  librariesForProject,
  uiLibrarySettingsFromConfig,
} from "../lib/uiLibraries.js";
import {
  buildDesignAnswer,
  defaultDesignBrief,
  loadDesignProposalState,
  makeDesignProject,
  normalizeDesignBrief,
  saveDesignProposalState,
  validateDesignBrief,
} from "../lib/uiDesignState.js";
import {
  directionToSourceDesign,
  loadDesignBrief,
  loadDesignDirections,
} from "../lib/uiDesignApi.js";
import { DesignBriefPanel } from "./design-brief-panel.jsx";
import { PageMap } from "./page-map.jsx";
import { DirectionGrid } from "./direction-grid.jsx";
import { KitDrawer } from "./kit-drawer.jsx";
import { ConfirmBar } from "./confirm-bar.jsx";

function initialRestore(questionId) {
  return loadDesignProposalState(questionId) || {};
}

export function DesignProposalCard({
  initialPrompt = "",
  projectContext = null,
  questionId = "",
  busy = false,
  onCancel,
  onConfirm,
  onOpenStudio,
  onManageLibraries,
  onKeepExisting,
}) {
  const project = projectContext || {};
  const restoredRef = useRef(null);
  if (!restoredRef.current) restoredRef.current = initialRestore(questionId);
  const restored = restoredRef.current;
  const restoredBrief = restored.brief ? normalizeDesignBrief(restored.brief) : null;
  const hasRestoredBrief = Boolean(restoredBrief?.pages?.length);

  const [prompt, setPrompt] = useState(
    typeof restored.prompt === "string" ? restored.prompt : initialPrompt,
  );
  const [brief, setBrief] = useState(restoredBrief);
  const [directions, setDirections] = useState(
    Array.isArray(restored.directions) && restored.directions.length === 3 ? restored.directions : [],
  );
  const [selectedId, setSelectedId] = useState(String(restored.selectedId || ""));
  const [engine, setEngine] = useState(
    restored.engine
      || restoredBrief?.engine
      || { provider: "fallback", model: "", status: "fallback", reason: "" },
  );
  const [scan, setScan] = useState(restored.scan || null);
  const [loadingBrief, setLoadingBrief] = useState(!hasRestoredBrief);
  const [loadingDirections, setLoadingDirections] = useState(
    !(Array.isArray(restored.directions) && restored.directions.length === 3),
  );
  const [loadError, setLoadError] = useState("");
  const [draftOnly, setDraftOnly] = useState(false);
  const [libraryOptions, setLibraryOptions] = useState([]);
  const [keepExisting, setKeepExisting] = useState(Boolean(restored.keepExisting));
  const [keepConfirmOpen, setKeepConfirmOpen] = useState(false);
  const [kitOpen, setKitOpen] = useState(false);
  const [kitSelection, setKitSelection] = useState(
    Array.isArray(restored.kitSelection) ? restored.kitSelection : [],
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const submittingRef = useRef(false);
  const loadSeqRef = useRef(0);

  const selectedDirection = directions.find((direction) => direction.id === selectedId) || null;
  const validation = useMemo(
    () => (brief ? validateDesignBrief(brief) : { ok: false, issues: [{ field: "brief", message: "正在生成设计简报" }], brief: null }),
    [brief],
  );
  const valid = validation.ok;

  // UI 库选项只用于简报里的约束，不参与页面生成。
  useEffect(() => {
    let alive = true;
    ask("settings")
      .then((result) => {
        if (!alive) return;
        const settings = result?.data
          ? uiLibrarySettingsFromConfig(result.data)
          : DEFAULT_UI_LIBRARY_SETTINGS;
        setLibraryOptions(librariesForProject(settings, project));
      })
      .catch(() => {
        if (alive) setLibraryOptions([]);
      });
    return () => {
      alive = false;
    };
  }, [project]);

  const runGeneration = async ({ refresh = false } = {}) => {
    const seq = ++loadSeqRef.current;
    setLoadingBrief(true);
    setLoadingDirections(true);
    setLoadError("");
    setSubmitError("");
    if (refresh) {
      setSelectedId("");
      setDirections([]);
    }
    const briefResult = await loadDesignBrief({
      questionId,
      goal: prompt || initialPrompt,
      workspacePath: project.workspacePath || "",
      projectContext: project,
      refresh,
    });
    if (seq !== loadSeqRef.current) return;
    setBrief(briefResult.brief);
    setEngine(briefResult.engine || briefResult.brief?.engine || engine);
    setScan(briefResult.scan || null);
    setDraftOnly(Boolean(briefResult.local) || (briefResult.engine?.provider || "fallback") !== "model");
    setLoadError(briefResult.error || "");
    setLoadingBrief(false);

    const directionResult = await loadDesignDirections({
      questionId,
      brief: briefResult.brief,
      refresh,
    });
    if (seq !== loadSeqRef.current) return;
    setDirections(directionResult.directions || []);
    setEngine((current) => directionResult.engine?.provider === "model" ? directionResult.engine : current);
    setLoadingDirections(false);
  };

  useEffect(() => {
    void runGeneration({ refresh: false });
    // 同一个 questionId 只生成一次；手动点「重新生成」才刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId]);

  const rerollDirections = async () => {
    if (!brief) return;
    setLoadingDirections(true);
    setSelectedId("");
    setSubmitError("");
    const result = await loadDesignDirections({ questionId, brief, refresh: true });
    setDirections(result.directions || []);
    setLoadingDirections(false);
    if (result.engine?.provider === "model") setEngine(result.engine);
  };

  useEffect(() => {
    if (!selectedId) return;
    if (!directions.some((direction) => direction.id === selectedId)) setSelectedId("");
  }, [directions, selectedId]);

  useEffect(() => {
    if (!brief) return;
    saveDesignProposalState(questionId, {
      prompt,
      brief,
      directions,
      selectedId,
      engine,
      scan,
      keepExisting,
      kitSelection,
    });
  }, [brief, directions, engine, keepExisting, kitSelection, prompt, questionId, scan, selectedId]);

  useEffect(() => {
    if (!keepConfirmOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setKeepConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keepConfirmOpen]);

  function patchBrief(patch) {
    setSubmitError("");
    if (typeof patch.goal === "string") setPrompt(patch.goal);
    setBrief((current) =>
      normalizeDesignBrief({ ...(current || defaultDesignBrief({ prompt, projectContext: project })), ...patch }, current));
  }

  function updatePage(index, nextPage) {
    setBrief((current) => {
      const pages = (current?.pages || []).map((page, pageIndex) =>
        pageIndex === index ? { ...page, ...nextPage } : page);
      return normalizeDesignBrief({ ...current, pages }, current);
    });
  }

  async function runSubmission(action) {
    if (submittingRef.current || busy) return false;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      const result = await action();
      if (result === false || result?.ok === false) {
        setSubmitError(String(result?.error || "设计规格提交失败，当前选择已保留，可直接重试。"));
        return false;
      }
      return true;
    } catch (error) {
      setSubmitError(String(error?.message || error || "设计规格提交失败，当前选择已保留。"));
      return false;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function confirmSelection() {
    if (!valid || submittingRef.current || busy) return;
    if (keepExisting) {
      void runSubmission(async () => (onKeepExisting ? onKeepExisting(validation.brief) : onCancel?.()));
      return;
    }
    if (!selectedDirection) return;
    const design = directionToSourceDesign(selectedDirection, validation.brief);
    design.kit = kitSelection;
    void runSubmission(async () => {
      const projectState = makeDesignProject({
        design,
        prompt,
        brief: validation.brief,
        projectContext: project,
      });
      const answer = buildDesignAnswer(projectState, design);
      answer.kit = kitSelection;
      answer.brief = projectState.brief;
      const implementationPrompt = designImplementationPrompt(answer, prompt);
      return onConfirm?.(answer, prompt, implementationPrompt);
    });
  }

  function openStudio() {
    if (!selectedDirection || !valid || busy || submittingRef.current) return;
    onOpenStudio?.(
      directionToSourceDesign(selectedDirection, validation.brief),
      prompt,
      validation.brief,
    );
  }

  return (
    <section
      className="plan-takeover design-proposal-card"
      data-change-type={brief?.changeType || "new"}
      data-draft-only={draftOnly ? "true" : "false"}
      role="region"
      aria-label="UI 设计简报与方向选择"
    >
      <div className="plan-takeover-strip design-proposal-strip">
        <span className="plan-takeover-dot" aria-hidden="true" />
        <span className="plan-takeover-kicker">Design Workbench</span>
        <div className="design-progress" aria-label="设计流程">
          <span className="on">01 简报</span>
          <span className={directions.length ? "on" : ""}>02 方向</span>
        </div>
        <span className="design-proposal-hint">
          简报来自后端模型与仓库证据；方向必须点选后才能确认
        </span>
        <button type="button" className="design-manage-link" onClick={onManageLibraries}>
          管理 UI 库
        </button>
      </div>

      {loadingBrief && !brief ? (
        <div className="design-loading-panel" role="status">
          <b>正在生成设计简报</b>
          <span>读取任务计划、仓库页面、OpenAPI 与实体字段，按功能建立页面地图…</span>
          <div className="design-loading-bars" aria-hidden="true"><i /><i /><i /></div>
        </div>
      ) : (
        <div className="design-proposal-scroll">
          {draftOnly ? (
            <div className="design-draft-banner" role="note">
              <b>草稿推断</b>
              <span>
                {loadError
                  ? `后端简报不可用：${loadError}`
                  : "模型没有返回可用简报，页面按功能流生成线框；来源与字段需人工确认。"}
              </span>
              <button type="button" onClick={() => void runGeneration({ refresh: true })}>重新生成</button>
            </div>
          ) : null}
          <div className="design-proposal-layout">
            <div className="design-proposal-left">
              {brief ? (
                <DesignBriefPanel
                  brief={brief}
                  engine={engine}
                  scan={scan}
                  patchBrief={patchBrief}
                  libraryOptions={libraryOptions}
                  loading={loadingBrief}
                  onManageLibraries={onManageLibraries}
                />
              ) : null}
              {brief ? (
                <PageMap
                  brief={brief}
                  onChangePage={updatePage}
                  disabled={submitting || busy}
                />
              ) : null}
            </div>
            <div className="design-proposal-center">
              {brief ? (
                <DirectionGrid
                  brief={brief}
                  directions={directions}
                  selectedId={selectedId}
                  loading={loadingDirections}
                  disabled={submitting || busy}
                  engine={engine}
                  onSelect={(id) => {
                    setSelectedId(id);
                    setKeepExisting(false);
                    setSubmitError("");
                  }}
                  onReroll={() => void rerollDirections()}
                  onOpenKit={() => setKitOpen(true)}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}

      <ConfirmBar
        brief={brief}
        selectedDirection={selectedDirection}
        engine={engine}
        valid={valid}
        issues={validation.issues.map((issue) => issue.message)}
        busy={busy}
        submitting={submitting}
        keepExisting={keepExisting}
        onConfirm={confirmSelection}
        onOpenStudio={openStudio}
        onKeepExistingRequest={() => {
          setSubmitError("");
          setKeepConfirmOpen(true);
        }}
      />

      <KitDrawer
        open={kitOpen}
        onClose={() => setKitOpen(false)}
        scan={scan}
        direction={selectedDirection || directions[0] || null}
        onSelectionChange={(selection) => setKitSelection([selection])}
      />

      {submitError ? (
        <div className="design-submit-error" role="alert">
          <b>提交失败，当前简报和选择已保留</b>
          <span>{submitError}</span>
          <button type="button" onClick={confirmSelection} disabled={busy || submitting}>重试确认</button>
        </div>
      ) : null}

      {keepConfirmOpen ? (
        <div className="design-keep-confirm-backdrop" role="presentation">
          <section
            className="design-keep-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="design-keep-confirm-title"
          >
            <b id="design-keep-confirm-title">沿用项目现有视觉？</b>
            <p>不会引入新的 UI 库。页面、路由和业务任务仍会按当前简报执行。</p>
            <div>
              <button type="button" onClick={() => setKeepConfirmOpen(false)}>取消</button>
              <button
                type="button"
                className="primary"
                autoFocus
                onClick={() => {
                  setSelectedId("");
                  setKeepExisting(true);
                  setKeepConfirmOpen(false);
                }}
              >
                使用现有视觉
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}
