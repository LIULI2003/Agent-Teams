/** Design Workbench 2.0 的可编辑画布、草稿和交付确认。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { designImplementationPrompt } from "../lib/uiLibraries.js";
import {
  buildDesignAnswer,
  DESIGN_DEVICES,
  deliveryReadiness,
  designProjectForPreview,
  hiddenLayerIds,
  loadDesignDraft,
  makeDesignProject,
  normalizeDesignProject,
  saveDesignDraft,
} from "../lib/uiDesignState.js";
import { appConfirm } from "../lib/confirm.js";
import { DesignPreview } from "./design-preview.jsx";
import { DeliveryPanel } from "./delivery-panel.jsx";

const LAYER_ICONS = {
  page: "□",
  frame: "▦",
  text: "T",
  chart: "▥",
  code: "</>",
  grid: "▦",
  component: "◇",
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function sortedLayers(project, pageId) {
  return [...(project?.layers?.[pageId] || [])].sort((a, b) => a.order - b.order);
}

function classifyApplyError(message) {
  const text = String(message || "");
  if (/草稿|保存|存储|本地|draft/i.test(text)) return "draft";
  if (/任务|恢复|唤醒|继续|运行|超时|task|resume/i.test(text)) return "task";
  return "spec";
}

function initialStudioState({ design, prompt, projectContext, brief, questionId }) {
  const fallback = makeDesignProject({
    design,
    prompt,
    brief,
    projectContext,
  });
  const saved = loadDesignDraft(questionId);
  if (!saved) {
    return { project: fallback, hasDraft: false, restored: false, message: "" };
  }
  const savedDirection = String(saved.selectedDirection?.id || saved.sourceDesign?.id || "");
  if (savedDirection && savedDirection !== fallback.selectedDirection.id) {
    return {
      project: {
        ...fallback,
        status: "conflict",
      },
      hasDraft: true,
      restored: false,
      message: "检测到另一套方向的本地草稿。恢复会切换方案，当前选择尚未被覆盖。",
    };
  }
  return {
    project: normalizeDesignProject(saved, design, prompt, projectContext),
    hasDraft: true,
    restored: true,
    message: `已恢复 ${saved.savedAt ? new Date(saved.savedAt).toLocaleString() : "本地草稿"}`,
  };
}

export function UiDesignStudio({
  design,
  prompt = "",
  projectContext = {},
  brief,
  questionId = "local",
  busy = false,
  onClose,
  onBuild,
}) {
  const initialRef = useRef(null);
  if (!initialRef.current) {
    initialRef.current = initialStudioState({
      design,
      prompt,
      projectContext,
      brief,
      questionId,
    });
  }
  const [workingDesign, setWorkingDesign] = useState(initialRef.current.project);
  const workingRef = useRef(workingDesign);
  const [activePageId, setActivePageId] = useState(
    workingDesign.sourceDesign?.primaryPageId || workingDesign.pages[0]?.id || "",
  );
  const [selectedLayerId, setSelectedLayerId] = useState("canvas");
  const [device, setDevice] = useState("desktop");
  const [zoom, setZoom] = useState(90);
  const [grid, setGrid] = useState(true);
  const [changeCount, setChangeCount] = useState(0);
  const [saveState, setSaveState] = useState(
    initialRef.current.restored ? "saved" : initialRef.current.project.status === "conflict" ? "conflict" : "saved",
  );
  const [hasDraft, setHasDraft] = useState(initialRef.current.hasDraft);
  const [statusMessage, setStatusMessage] = useState(initialRef.current.message);
  const [previewing, setPreviewing] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [applyErrorKind, setApplyErrorKind] = useState("");
  const pastRef = useRef([]);
  const futureRef = useRef([]);
  const draggingPageRef = useRef("");
  const draggingLayerRef = useRef("");
  const dragRef = useRef(null);

  useEffect(() => {
    workingRef.current = workingDesign;
  }, [workingDesign]);

  const activePage =
    workingDesign.pages.find((page) => page.id === activePageId) || workingDesign.pages[0];
  const layers = useMemo(
    () => sortedLayers(workingDesign, activePage?.id),
    [workingDesign, activePage],
  );
  const selectedLayer = layers.find((layer) => layer.id === selectedLayerId) || layers[0] || null;
  const previewDesign = useMemo(() => {
    if (!activePage) return design || {};
    return {
      ...designProjectForPreview(workingDesign, activePage, design || {}),
      layers,
      duplicatedLayers: layers.filter((layer) => layer.generated && layer.visible !== false),
      hiddenLayers: hiddenLayerIds(workingDesign),
    };
  }, [activePage, design, layers, workingDesign]);
  const readiness = useMemo(() => deliveryReadiness(workingDesign), [workingDesign]);
  const delivery = readiness.delivery;
  const designSource = workingDesign.sourceDesign?.source || design?.source || null;
  const currentDevice = DESIGN_DEVICES.find((item) => item.id === device) || DESIGN_DEVICES[0];
  const deviceWidth =
    Number(workingDesign.responsive?.breakpoints?.[device]?.width) || currentDevice.width;
  const implementationPrompt = useMemo(
    () => designImplementationPrompt(buildDesignAnswer(workingDesign, design), prompt),
    [design, prompt, workingDesign],
  );

  const statusText =
    saveState === "dirty"
      ? "未保存"
      : saveState === "conflict"
        ? "冲突"
        : saveState === "saved"
          ? "已保存"
          : saveState;

  function replaceWorking(next, { record = true, count = 1 } = {}) {
    const current = workingRef.current;
    if (JSON.stringify(current) === JSON.stringify(next)) return false;
    if (record) {
      pastRef.current = [...pastRef.current.slice(-49), clone(current)];
      futureRef.current = [];
    }
    workingRef.current = next;
    setWorkingDesign(next);
    if (record) {
      setChangeCount((value) => value + count);
      setSaveState("dirty");
      setStatusMessage("");
    }
    return true;
  }

  function patchProject(updater, options) {
    return replaceWorking(
      (() => {
        const current = workingRef.current;
        const next = updater(clone(current));
        if (!next) return current;
        return {
          ...next,
          status: "draft",
          revision: Math.max(1, Number(current.revision) || 1) + 1,
        };
      })(),
      options,
    );
  }

  function patchActivePage(patch) {
    if (!activePage) return;
    patchProject((current) => ({
      ...current,
      pages: current.pages.map((page) => page.id === activePage.id ? { ...page, ...patch } : page),
    }));
  }

  function updateLayers(pageId, updater) {
    patchProject((current) => ({
      ...current,
      layers: {
        ...current.layers,
        [pageId]: updater([...(current.layers[pageId] || [])]),
      },
    }));
  }

  function saveDraftNow(showMessage = true) {
    const saved = saveDesignDraft(workingRef.current, questionId);
    if (!saved.ok) {
      setSaveState("dirty");
      setStatusMessage(saved.error || "草稿保存失败");
      return false;
    }
    workingRef.current = saved.project;
    setWorkingDesign(saved.project);
    setSaveState("saved");
    setHasDraft(true);
    if (showMessage) setStatusMessage(`已保存于 ${new Date(saved.savedAt).toLocaleTimeString()}`);
    return true;
  }

  async function saveAndClose() {
    if (applying) return;
    if (saveState === "dirty") {
      const confirmed = await appConfirm(
        "当前画布有未保存修改。\n\n保存草稿并返回方向页？下次进入会恢复这些修改。",
      );
      if (!confirmed) return;
    }
    if (!saveDraftNow(false)) return;
    onClose?.();
  }

  function undo() {
    const previous = pastRef.current.at(-1);
    if (!previous) return;
    futureRef.current = [clone(workingRef.current), ...futureRef.current.slice(0, 49)];
    pastRef.current = pastRef.current.slice(0, -1);
    workingRef.current = previous;
    setWorkingDesign(previous);
    setSaveState("dirty");
    setChangeCount((value) => value + 1);
  }

  function redo() {
    const next = futureRef.current[0];
    if (!next) return;
    pastRef.current = [...pastRef.current.slice(-49), clone(workingRef.current)];
    futureRef.current = futureRef.current.slice(1);
    workingRef.current = next;
    setWorkingDesign(next);
    setSaveState("dirty");
    setChangeCount((value) => value + 1);
  }

  function restoreDraft() {
    const saved = loadDesignDraft(questionId);
    if (!saved) {
      setStatusMessage("没有可恢复的本地草稿");
      return;
    }
    const restored = normalizeDesignProject(saved, design, prompt, projectContext);
    pastRef.current = [];
    futureRef.current = [];
    workingRef.current = restored;
    setWorkingDesign(restored);
    setActivePageId(restored.pages[0]?.id || "");
    setSelectedLayerId("canvas");
    setSaveState("saved");
    setChangeCount(0);
    setStatusMessage(`已恢复 ${saved.savedAt ? new Date(saved.savedAt).toLocaleString() : "本地草稿"}`);
  }

  function addPage(copyCurrent = false) {
    const current = workingRef.current;
    const source = copyCurrent ? activePage : current.pages[0];
    const id = newId("page");
    const number = current.pages.length + 1;
    const page = {
      ...(source || {}),
      id,
      name: copyCurrent ? `${activePage?.name || "页面"} 副本` : `新页面 ${number}`,
      route: copyCurrent ? `${activePage?.route || "/page"}/copy` : `/page-${number}`,
      purpose: copyCurrent ? activePage?.purpose : "新业务页面",
      components: copyCurrent ? [...(activePage?.components || [])] : ["PageShell", "Content"],
    };
    patchProject((project) => {
      const sourceLayers = copyCurrent ? sortedLayers(project, activePage?.id) : [];
      return {
        ...project,
        pages: [...project.pages, page],
        layers: {
          ...project.layers,
          [id]: sourceLayers.length
            ? sourceLayers.map((layer, index) => ({
                ...layer,
                id: index === 0 ? "canvas" : `${layer.id}-${id.slice(-3)}`,
                order: index,
              }))
            : [
                { id: "canvas", label: page.name, kind: "page", visible: true, order: 0, x: 0, y: 0 },
                { id: `content-${id.slice(-3)}`, label: "页面内容", kind: "frame", visible: true, order: 1, x: 0, y: 0 },
              ],
        },
      };
    });
    setActivePageId(id);
    setSelectedLayerId("canvas");
  }

  function removePage() {
    const current = workingRef.current;
    if (current.pages.length <= 1) return;
    const remaining = current.pages.filter((page) => page.id !== activePage?.id);
    const nextLayers = { ...current.layers };
    delete nextLayers[activePage?.id];
    patchProject((project) => ({
      ...project,
      pages: remaining,
      layers: nextLayers,
      components: project.components.map((component) => ({
        ...component,
        layerIds: (component.layerIds || []).filter((item) => item.pageId !== activePage?.id),
      })),
    }));
    setActivePageId(remaining[0]?.id || "");
    setSelectedLayerId("canvas");
  }

  function movePage(pageId, direction) {
    patchProject((project) => {
      const index = project.pages.findIndex((page) => page.id === pageId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= project.pages.length) return project;
      const pages = [...project.pages];
      [pages[index], pages[target]] = [pages[target], pages[index]];
      return { ...project, pages };
    });
  }

  function reorderPage(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    patchProject((project) => {
      const pages = [...project.pages];
      const from = pages.findIndex((page) => page.id === fromId);
      const to = pages.findIndex((page) => page.id === toId);
      if (from < 0 || to < 0) return project;
      const [moved] = pages.splice(from, 1);
      pages.splice(to, 0, moved);
      return { ...project, pages };
    });
  }

  function updateLayer(layerId, patch, options) {
    updateLayers(activePage.id, (items) =>
      items.map((layer) => layer.id === layerId ? { ...layer, ...patch } : layer),
    );
    if (options?.refresh) setWorkingDesign((value) => ({ ...value }));
  }

  function reorderLayer(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    updateLayers(activePage.id, (items) => {
      const ordered = [...items].sort((a, b) => a.order - b.order);
      const from = ordered.findIndex((layer) => layer.id === fromId);
      const to = ordered.findIndex((layer) => layer.id === toId);
      if (from < 0 || to < 0) return items;
      const [moved] = ordered.splice(from, 1);
      ordered.splice(to, 0, moved);
      return ordered.map((layer, index) => ({ ...layer, order: index }));
    });
  }

  function removeLayer() {
    if (!selectedLayer || selectedLayer.id === "canvas") return;
    updateLayers(activePage.id, (items) =>
      items.filter((layer) => layer.id !== selectedLayer.id),
    );
    setSelectedLayerId("canvas");
  }

  function duplicateLayer() {
    if (!selectedLayer) return;
    const id = newId("element");
    updateLayers(activePage.id, (items) => [
      ...items,
      {
        ...selectedLayer,
        id,
        generated: true,
        label: `${selectedLayer.label} 副本`,
        order: items.length,
        x: (Number(selectedLayer.x) || 0) + 16,
        y: (Number(selectedLayer.y) || 0) + 16,
      },
    ]);
    setSelectedLayerId(id);
  }

  function alignSelected(mode) {
    if (!selectedLayer) return;
    const x = mode === "left" ? 0 : mode === "right" ? Math.max(0, deviceWidth - 360) : 96;
    updateLayer(selectedLayer.id, { x });
  }

  function beginLayerDrag(layerId, event) {
    if (!activePage || layerId === "canvas") return;
    setSelectedLayerId(layerId);
    const base = clone(workingRef.current);
    const startLayer = sortedLayers(base, activePage.id).find((layer) => layer.id === layerId);
    if (!startLayer) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    dragRef.current = { layerId, base };

    const onMove = (moveEvent) => {
      const dx = (moveEvent.clientX - startX) / (zoom / 100);
      const dy = (moveEvent.clientY - startY) / (zoom / 100);
      if (Math.abs(dx) + Math.abs(dy) < 2) return;
      moved = true;
      setWorkingDesign((current) => {
        const next = {
          ...current,
          status: "draft",
          layers: {
            ...current.layers,
            [activePage.id]: sortedLayers(current, activePage.id).map((layer) =>
              layer.id === layerId
                ? {
                    ...layer,
                    x: Math.round((Number(startLayer.x) || 0) + dx),
                    y: Math.round((Number(startLayer.y) || 0) + dy),
                  }
                : layer,
            ),
          },
        };
        workingRef.current = next;
        return next;
      });
      setSaveState("dirty");
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      dragRef.current = null;
      if (!moved) return;
      pastRef.current = [...pastRef.current.slice(-49), base];
      futureRef.current = [];
      const next = {
        ...workingRef.current,
        revision: Math.max(1, Number(base.revision) || 1) + 1,
      };
      workingRef.current = next;
      setWorkingDesign(next);
      setChangeCount((value) => value + 1);
      setSaveState("dirty");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }

  function toggleComponent(componentId) {
    patchProject((current) => ({
      ...current,
      components: current.components.map((component) =>
        component.id === componentId
          ? { ...component, visible: component.visible === false }
          : component,
      ),
    }));
  }

  function moveComponent(componentId, direction) {
    patchProject((current) => {
      const components = [...current.components].sort((a, b) => a.order - b.order);
      const index = components.findIndex((component) => component.id === componentId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= components.length) return current;
      [components[index], components[target]] = [components[target], components[index]];
      return {
        ...current,
        components: components.map((component, order) => ({ ...component, order })),
      };
    });
  }

  function patchContent(patch) {
    patchProject((current) => ({
      ...current,
      content: { ...current.content, ...patch },
    }));
  }

  function patchToken(key, value) {
    patchProject((current) => ({
      ...current,
      tokens: { ...current.tokens, [key]: value },
    }));
  }

  function patchBreakpoint(deviceId, patch) {
    patchProject((current) => ({
      ...current,
      responsive: {
        ...current.responsive,
        breakpoints: {
          ...current.responsive.breakpoints,
          [deviceId]: {
            ...current.responsive.breakpoints[deviceId],
            ...patch,
          },
        },
      },
    }));
  }

  async function applyDesign() {
    if (applying || busy) return;
    if (!saveDraftNow(true)) {
      setApplyErrorKind("draft");
      setApplyError("浏览器草稿保存失败，请检查本地存储或释放空间后重试。");
      return;
    }
    if (!readiness.ok) {
      setApplyErrorKind(readiness.issues.some((issue) => issue.kind === "draft") ? "draft" : "spec");
      setApplyError(readiness.issues[0]?.message || "交付规格不完整，请先修正。");
      return;
    }
    setApplying(true);
    setApplyError("");
    setApplyErrorKind("");
    setSaveState("applying");
    const projectForAnswer = buildDesignAnswer(workingRef.current, design);
    let result;
    try {
      result = await onBuild?.(projectForAnswer, prompt, implementationPrompt);
    } catch (error) {
      const message = String(error?.message || error || "应用失败");
      result = { ok: false, error: message, errorKind: classifyApplyError(message) };
    }
    if (result === false || result?.ok === false) {
      setApplying(false);
      setSaveState("failed");
      setApplyError(String(result?.error || "设计规格提交失败。草稿已保留，可直接重试。"));
      setApplyErrorKind(String(result?.errorKind || classifyApplyError(result?.error)));
      saveDraftNow(false);
      return;
    }
    const applied = {
      ...workingRef.current,
      status: "applied",
      revision: Math.max(1, Number(workingRef.current.revision) || 1) + 1,
    };
    workingRef.current = applied;
    setWorkingDesign(applied);
    saveDesignDraft(applied, questionId);
    setApplying(false);
    setDeliveryOpen(false);
  }

  useEffect(() => {
    const onBeforeUnload = (event) => {
      const unsaved = ["draft", "failed"].includes(String(workingRef.current.status || ""));
      saveDesignDraft(workingRef.current, questionId);
      if (unsaved) {
        event.preventDefault();
        event.returnValue = "当前画布有未保存修改，确定离开？";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      saveDesignDraft(workingRef.current, questionId);
    };
  }, [questionId]);

  useEffect(() => {
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (event.key !== "Escape" || applying) return;
      if (previewing) setPreviewing(false);
      else if (deliveryOpen) setDeliveryOpen(false);
      else void saveAndClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function openDeliveryIssue(kind) {
    const issue = readiness.issues.find((item) => item.kind === kind) || readiness.issues[0];
    const pageMatch = /^pages\.(\d+)\./.exec(String(issue?.field || ""));
    if (pageMatch) {
      const page = workingRef.current.pages[Number(pageMatch[1])];
      if (page) {
        setActivePageId(page.id);
        setSelectedLayerId("canvas");
      }
    }
    setDeliveryOpen(false);
    setStatusMessage(
      kind === "draft"
        ? "请先修正页面简报中的名称、路由、用途或交付文件"
        : kind === "spec"
          ? "请先补齐交付规格中的组件、令牌、断点或文件"
          : "任务恢复失败，草稿已保留，可直接重试提交",
    );
  }

  if (!activePage) {
    return (
      <div className="ud-studio" role="dialog" aria-modal="true" aria-label="UI 设计画布">
        <div className="ud-empty-state">
          <b>当前方案没有可用页面</b>
          <span>返回提案重新选择一套方案，或恢复本地草稿。</span>
          <button type="button" onClick={onClose}>返回提案</button>
        </div>
      </div>
    );
  }

  return (
    <div className="ud-studio" role="dialog" aria-modal="true" aria-label="UI 设计画布">
      <header className="ud-studio-head">
        <div className="ud-studio-title">
          <button type="button" className="ud-round-btn" onClick={() => void saveAndClose()} title="返回并保存草稿">←</button>
          <span className="ud-studio-logo" aria-hidden="true">D</span>
          <div>
            <b>{workingDesign.selectedDirection?.name || design?.name || "设计画布"}</b>
            <span>{activePage.name} · {workingDesign.selectedDirection?.libraryName || design?.libraryName} · R{workingDesign.revision}</span>
          </div>
        </div>
        <nav className="ud-workflow" aria-label="设计流程">
          <span>01 简报</span><span>02 方向</span><span className="on">03 画布</span><span>04 交付</span>
        </nav>
        <div className="ud-studio-actions">
          <button type="button" onClick={undo} disabled={!pastRef.current.length} title="撤销 Ctrl+Z">撤销</button>
          <button type="button" onClick={redo} disabled={!futureRef.current.length} title="重做 Ctrl+Shift+Z">重做</button>
          <button type="button" onClick={() => saveDraftNow(true)}>保存草稿</button>
          <button type="button" onClick={() => setPreviewing(true)}>预览</button>
          <button
            type="button"
            className="primary"
            onClick={() => setDeliveryOpen(true)}
            disabled={busy || applying}
          >
            交付
          </button>
        </div>
      </header>

      {statusMessage ? <div className="ud-status-banner" role="status">{statusMessage}</div> : null}

      <div className="ud-studio-body">
        <aside className="ud-left-rail">
          <div className="ud-left-head">
            <b>页面与图层</b>
            <span>{workingDesign.pages.length} 个页面</span>
          </div>
          <div className="ud-pages">
            {workingDesign.pages.map((page, index) => (
              <div
                className={"ud-page-row" + (activePage.id === page.id ? " on" : "")}
                draggable
                onDragStart={() => { draggingPageRef.current = page.id; }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  reorderPage(draggingPageRef.current, page.id);
                  draggingPageRef.current = "";
                }}
                key={page.id}
              >
                <button
                  type="button"
                  className="ud-page-select"
                  onClick={() => {
                    setActivePageId(page.id);
                    setSelectedLayerId("canvas");
                  }}
                >
                  <i>▤</i>
                  <span><b>{page.name}</b><small>{page.route}</small></span>
                </button>
                <span className="ud-page-order">
                  <button type="button" onClick={() => movePage(page.id, -1)} disabled={index === 0} aria-label={`上移 ${page.name}`}>↑</button>
                  <button type="button" onClick={() => movePage(page.id, 1)} disabled={index === workingDesign.pages.length - 1} aria-label={`下移 ${page.name}`}>↓</button>
                </span>
              </div>
            ))}
            <div className="ud-page-actions">
              <button type="button" onClick={() => addPage(false)}>＋ 新建</button>
              <button type="button" onClick={() => addPage(true)}>复制</button>
              <button type="button" onClick={removePage} disabled={workingDesign.pages.length <= 1}>删除</button>
            </div>
          </div>
          <div className="ud-layer-panel-head">
            <b>图层</b>
            <span>{layers.length} 个元素</span>
          </div>
          <div className="ud-layer-list">
            {layers.map((layer) => (
              <div
                className={"ud-layer-row" + (selectedLayer?.id === layer.id ? " on" : "") + (layer.visible === false ? " is-hidden" : "")}
                draggable
                onDragStart={() => { draggingLayerRef.current = layer.id; }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  reorderLayer(draggingLayerRef.current, layer.id);
                  draggingLayerRef.current = "";
                }}
                key={layer.id}
              >
                <button
                  type="button"
                  className="ud-layer-visibility"
                  aria-label={layer.visible === false ? `显示 ${layer.label}` : `隐藏 ${layer.label}`}
                  onClick={() => updateLayer(layer.id, { visible: layer.visible === false })}
                >
                  {layer.visible === false ? "○" : "●"}
                </button>
                <button
                  type="button"
                  className="ud-layer-select"
                  onClick={() => setSelectedLayerId(layer.id)}
                >
                  <i>{LAYER_ICONS[layer.kind] || "◇"}</i>
                  <span>{layer.label}</span>
                </button>
              </div>
            ))}
          </div>
        </aside>

        <main className="ud-canvas-wrap">
          <div className="ud-canvas-toolbar">
            <div className="ud-device-switch">
              {DESIGN_DEVICES.map((item) => (
                <button
                  type="button"
                  className={device === item.id ? "on" : ""}
                  disabled={!workingDesign.responsive?.enabled?.includes(item.id)}
                  onClick={() => {
                    setDevice(item.id);
                    patchProject((current) => ({
                      ...current,
                      responsive: { ...current.responsive, selected: item.id },
                    }));
                  }}
                  key={item.id}
                >
                  {item.label} · {workingDesign.responsive?.breakpoints?.[item.id]?.width || item.width}
                </button>
              ))}
            </div>
            <span className="ud-canvas-name">{activePage.name} / {activePage.route}</span>
            <div className="ud-canvas-tools">
              <button type="button" className={grid ? "on" : ""} onClick={() => setGrid((value) => !value)}>网格</button>
              <div className="ud-zoom">
                <button type="button" onClick={() => setZoom((value) => Math.max(40, value - 10))}>−</button>
                <span>{zoom}%</span>
                <button type="button" onClick={() => setZoom((value) => Math.min(140, value + 10))}>＋</button>
              </div>
            </div>
          </div>
          <div className={"ud-canvas" + (grid ? " show-grid" : "")} onClick={() => setSelectedLayerId("canvas")}>
            <div
              className="ud-artboard"
              style={{ width: Math.min(deviceWidth, 1440), transform: `scale(${zoom / 100})` }}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="ud-artboard-label">
                <span>{activePage.name} / {currentDevice.label} {deviceWidth}px</span>
                <em>{activePage.route} · R{workingDesign.revision}</em>
              </div>
              <DesignPreview
                design={previewDesign}
                layout={activePage.layout}
                pageTitle={activePage.name}
                pageId={activePage.id}
                selectedLayer={selectedLayer?.id || ""}
                onSelectLayer={setSelectedLayerId}
                editable
                onDragLayer={beginLayerDrag}
                layerPositions={Object.fromEntries(layers.map((layer) => [layer.id, layer]))}
                layerOrder={Object.fromEntries(layers.map((layer) => [layer.id, layer.order]))}
              />
            </div>
          </div>
          <div className="ud-canvas-status">
            <span><i className={saveState} />{statusText}</span>
            <span>{statusMessage || `画布中的修改会直接进入交付规格`}</span>
          </div>
        </main>

        <aside className="ud-inspector">
          <div className="ud-inspector-head">
            <b>属性检查器</b>
            <span>{selectedLayer?.kind || "页面"}</span>
          </div>
          <section className="ud-inspector-section">
            <span className="ud-section-label">当前页面</span>
            <div className="ud-prop-grid">
              <label>页面名称<input value={activePage.name} onChange={(event) => patchActivePage({ name: event.target.value })} /></label>
              <label>路由<input value={activePage.route} onChange={(event) => patchActivePage({ route: event.target.value })} /></label>
              <label className="wide">用途<textarea value={activePage.purpose} onChange={(event) => patchActivePage({ purpose: event.target.value })} rows={2} /></label>
            </div>
          </section>

          {selectedLayer ? (
            <section className="ud-inspector-section">
              <span className="ud-section-label">选中元素</span>
              <div className="ud-prop-grid">
                <label className="wide">名称<input value={selectedLayer.label} onChange={(event) => updateLayer(selectedLayer.id, { label: event.target.value })} /></label>
                <label>X<input type="number" value={selectedLayer.x || 0} onChange={(event) => updateLayer(selectedLayer.id, { x: Number(event.target.value) })} /></label>
                <label>Y<input type="number" value={selectedLayer.y || 0} onChange={(event) => updateLayer(selectedLayer.id, { y: Number(event.target.value) })} /></label>
              </div>
              <div className="ud-align-actions">
                <button type="button" onClick={() => alignSelected("left")}>左对齐</button>
                <button type="button" onClick={() => alignSelected("center")}>居中</button>
                <button type="button" onClick={() => alignSelected("right")}>右对齐</button>
                <button type="button" onClick={duplicateLayer}>复制元素</button>
                <button type="button" onClick={removeLayer} disabled={selectedLayer.id === "canvas"}>删除</button>
              </div>
            </section>
          ) : null}

          <section className="ud-inspector-section">
            <span className="ud-section-label">颜色与字体</span>
            <div className="ud-token-row">
              {[
                ["页面背景", "background"],
                ["面板", "surface"],
                ["主文字", "text"],
                ["强调色", "accent"],
              ].map(([label, key]) => (
                <label className="ud-token" key={key}>
                  <i style={{ background: workingDesign.tokens[key] }} />
                  <span>{label}</span>
                  <input
                    type="color"
                    value={workingDesign.tokens[key] || "#000000"}
                    onChange={(event) => patchToken(key, event.target.value)}
                    aria-label={`${label}颜色`}
                  />
                  <code>{workingDesign.tokens[key]}</code>
                </label>
              ))}
            </div>
            <div className="ud-prop-grid">
              <label>圆角
                <select value={workingDesign.tokens.radius} onChange={(event) => patchToken("radius", event.target.value)}>
                  <option value="10px">10px</option>
                  <option value="14px">14px</option>
                </select>
              </label>
              <label>字体<input value={workingDesign.tokens.font || ""} onChange={(event) => patchToken("font", event.target.value)} /></label>
            </div>
          </section>

          <section className="ud-inspector-section">
            <span className="ud-section-label">文案与示例数据</span>
            <div className="ud-prop-grid">
              <label className="wide">标题<input value={workingDesign.content.headline || ""} onChange={(event) => patchContent({ headline: event.target.value })} /></label>
              <label>主按钮<input value={workingDesign.content.primaryAction || ""} onChange={(event) => patchContent({ primaryAction: event.target.value })} /></label>
              <label>搜索提示<input value={workingDesign.content.searchPlaceholder || ""} onChange={(event) => patchContent({ searchPlaceholder: event.target.value })} /></label>
              <label className="wide">示例数据
                <textarea
                  rows={4}
                  value={(workingDesign.content.sampleRows || []).map((row) => `${row.title || ""} | ${row.owner || ""} | ${row.status || ""}`).join("\n")}
                  onChange={(event) => {
                    const sampleRows = event.target.value.split(/\r?\n/).filter(Boolean).map((line) => {
                      const [title = "", owner = "", status = "待开始"] = line.split("|").map((item) => item.trim());
                      return { title, owner, status };
                    });
                    patchContent({ sampleRows });
                  }}
                />
              </label>
            </div>
          </section>

          <section className="ud-inspector-section">
            <span className="ud-section-label">组件显隐与顺序</span>
            <div className="ud-component-list">
              {[...workingDesign.components].sort((a, b) => a.order - b.order).map((component, index) => (
                <div className={component.visible === false ? "is-hidden" : ""} key={component.id}>
                  <button type="button" className="ud-component-eye" onClick={() => toggleComponent(component.id)} aria-label={`${component.visible === false ? "显示" : "隐藏"} ${component.name}`}>
                    {component.visible === false ? "○" : "●"}
                  </button>
                  <b>{component.name}</b>
                  <span>
                    <button type="button" onClick={() => moveComponent(component.id, -1)} disabled={index === 0}>↑</button>
                    <button type="button" onClick={() => moveComponent(component.id, 1)} disabled={index === workingDesign.components.length - 1}>↓</button>
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="ud-inspector-section">
            <span className="ud-section-label">响应式规则</span>
            {DESIGN_DEVICES.map((item) => (
              <div className="ud-breakpoint-row" key={item.id}>
                <b>{item.label}</b>
                <input
                  type="number"
                  aria-label={`${item.label}宽度`}
                  value={workingDesign.responsive.breakpoints?.[item.id]?.width || item.width}
                  onChange={(event) => patchBreakpoint(item.id, { width: Number(event.target.value) })}
                />
                <span>px</span>
              </div>
            ))}
          </section>
        </aside>
      </div>

      <footer className="ud-studio-foot">
        <div>
          <b>{activePage.name}</b>
          <span>{activePage.purpose}</span>
        </div>
        <span>变更 {changeCount} 项</span>
        <span className={"ud-save-chip " + saveState}><i />{statusText}</span>
        <span>{hasDraft ? "本地草稿可用" : "尚未保存草稿"}</span>
        <button type="button" onClick={restoreDraft} disabled={!hasDraft}>恢复草稿</button>
        <button type="button" className="primary" onClick={() => setDeliveryOpen(true)} disabled={busy || applying}>
          检查并交付{readiness.ok ? "" : ` · ${readiness.issues.length} 项待修`}
        </button>
      </footer>

      {previewing ? (
        <div className="ud-preview-overlay" role="dialog" aria-modal="true" aria-label="设计预览">
          <header><b>{activePage.name} · 实时预览</b><button type="button" onClick={() => setPreviewing(false)}>关闭</button></header>
          <div className="ud-preview-stage" data-device={device}>
            <DesignPreview
              design={previewDesign}
              layout={activePage.layout}
              pageTitle={activePage.name}
              pageId={activePage.id}
              layerPositions={Object.fromEntries(layers.map((layer) => [layer.id, layer]))}
              layerOrder={Object.fromEntries(layers.map((layer) => [layer.id, layer.order]))}
            />
          </div>
        </div>
      ) : null}

      <DeliveryPanel
        open={deliveryOpen}
        applying={applying}
        busy={busy}
        error={applyError}
        errorKind={applyErrorKind}
        readiness={readiness}
        delivery={delivery}
        designSource={designSource}
        revision={workingDesign.revision}
        onClose={() => setDeliveryOpen(false)}
        onApply={applyDesign}
        onFixIssue={openDeliveryIssue}
      />
    </div>
  );
}
