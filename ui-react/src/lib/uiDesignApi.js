/**
 * UI 设计简报 / 方向的桥接层。
 *
 * 主路径：后端 uiDesignBrief / uiDesignDirections。
 * 只有桥接不可达或后端明确失败时，才用本地功能流生成草稿，并把
 * engine.provider 固定为 fallback，UI 据此显示「草稿推断」。
 */
import { ask } from "../bridge.js";
import { inferClientDesignBrief, inferClientDesignDirections } from "./uiDesignDomains.js";

const SOURCES = new Set(["contract", "repo", "inferred"]);
const DENSITIES = new Set(["compact", "standard", "comfortable"]);

function text(value, max = 300) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function normalizePageFields(value) {
  return (Array.isArray(value) ? value : [])
    .map((field) => {
      if (!field || typeof field !== "object") return null;
      const name = text(field.name, 80);
      if (!name) return null;
      return {
        name,
        type: text(field.type || "string", 40),
        required: field.required !== false,
        source: SOURCES.has(String(field.source)) ? String(field.source) : "",
        confidence: Number.isFinite(Number(field.confidence)) ? Math.max(0, Math.min(1, Number(field.confidence))) : NaN,
      };
    })
    .filter(Boolean);
}

export function normalizeBriefPayload(value, fallback = {}) {
  const brief = value && typeof value === "object" ? value : {};
  const pages = (Array.isArray(brief.pages) ? brief.pages : []).map((page, index) => ({
    id: text(page?.id || `page-${index + 1}`, 80),
    name: text(page?.name || "", 80),
    route: text(page?.route || "", 160),
    purpose: text(page?.purpose || "", 240),
    files: Array.isArray(page?.files) ? page.files.map((file) => text(file, 260)).filter(Boolean) : [],
    layout: text(page?.layout || "workspace", 40),
    components: Array.isArray(page?.components) ? [...new Set(page.components.map((item) => text(item, 80)).filter(Boolean))] : [],
    fields: normalizePageFields(page?.fields),
    source: SOURCES.has(String(page?.source)) ? String(page.source) : "",
    confidence: Number.isFinite(Number(page?.confidence)) ? Math.max(0, Math.min(1, Number(page.confidence))) : NaN,
    evidence: Array.isArray(page?.evidence) ? page.evidence.map((item) => text(item, 200)).filter(Boolean).slice(0, 6) : [],
  }));
  const engineRaw = brief.engine && typeof brief.engine === "object" ? brief.engine : {};
  const engine = {
    provider: engineRaw.provider === "model" ? "model" : "fallback",
    model: text(engineRaw.model, 120),
    status: engineRaw.status === "ready" ? "ready" : "fallback",
    generatedAt: text(engineRaw.generatedAt || new Date().toISOString(), 40),
    reason: text(engineRaw.reason, 300),
  };
  return {
    ...fallback,
    ...brief,
    version: 3,
    goal: text(brief.goal || fallback.goal || "", 300),
    projectName: text(brief.projectName || fallback.projectName || "", 120),
    technologyStack: text(brief.technologyStack || fallback.technologyStack || "沿用项目现有技术栈", 220),
    uiLibraryId: text(brief.uiLibraryId || fallback.uiLibraryId || "", 80),
    uiLibraryName: text(brief.uiLibraryName || fallback.uiLibraryName || "", 120),
    packageName: text(brief.packageName || fallback.packageName || "", 120),
    changeType: ["new", "redesign", "refinement"].includes(String(brief.changeType))
      ? String(brief.changeType)
      : fallback.changeType || "new",
    pages,
    currentPageId: text(brief.currentPageId || pages[0]?.id || "", 80),
    targetPageId: text(brief.targetPageId || pages[0]?.id || "", 80),
    targetRegions: Array.isArray(brief.targetRegions) ? brief.targetRegions.map(String).slice(0, 6) : fallback.targetRegions || [],
    primaryPageId: text(
      brief.primaryPageId
      || (pages.find((page) => page.layout !== "auth") || pages[0])?.id
      || "",
      80,
    ),
    frontendTasks: (Array.isArray(brief.frontendTasks) ? brief.frontendTasks : fallback.frontendTasks || []).map((task) => ({
      id: text(task?.id || task?.title || "", 80),
      title: text(task?.title || "前端任务", 160),
      owner: text(task?.owner || "待分派", 80),
      deliverable: Array.isArray(task?.deliverable) ? task.deliverable.map(String).slice(0, 12) : [],
    })),
    reusableComponents: Array.isArray(brief.reusableComponents)
      ? [...new Set(brief.reusableComponents.map((item) => text(item, 80)).filter(Boolean))].slice(0, 10)
      : fallback.reusableComponents || [],
    responsive: Array.isArray(brief.responsive)
      ? brief.responsive.map(String).filter((id) => ["desktop", "tablet", "mobile"].includes(id))
      : fallback.responsive || ["desktop", "tablet", "mobile"],
    constraints: Array.isArray(brief.constraints) ? brief.constraints.map((item) => text(item, 200)).slice(0, 8) : fallback.constraints || [],
    dependencyPolicy: ["allow", "reuse", "none"].includes(String(brief.dependencyPolicy))
      ? String(brief.dependencyPolicy)
      : fallback.dependencyPolicy || "allow",
    entities: Array.isArray(brief.entities) ? brief.entities.slice(0, 16) : fallback.entities || [],
    apiOperations: Array.isArray(brief.apiOperations) ? brief.apiOperations.slice(0, 48) : fallback.apiOperations || [],
    evidence: Array.isArray(brief.evidence) ? brief.evidence.map((item) => text(item, 220)).slice(0, 16) : fallback.evidence || [],
    engine,
  };
}

export function normalizeDirectionsPayload(value, brief) {
  const raw = value && typeof value === "object" ? value : {};
  const list = Array.isArray(raw.directions) ? raw.directions : [];
  const engineRaw = raw.engine && typeof raw.engine === "object" ? raw.engine : {};
  const directions = list.slice(0, 3).map((entry, index) => {
    const tokens = entry?.tokens && typeof entry.tokens === "object" ? entry.tokens : {};
    return {
      id: text(entry?.id || `direction-${index + 1}`, 60),
      name: text(entry?.name || `方向 ${index + 1}`, 100),
      subtitle: text(entry?.subtitle || "", 160),
      description: text(entry?.description || "", 240),
      recommended: entry?.recommended === true,
      source: entry?.source === "model" ? "model" : "fallback",
      confidence: Number.isFinite(Number(entry?.confidence)) ? Math.max(0, Math.min(1, Number(entry.confidence))) : 0.5,
      pageId: text(entry?.pageId || brief?.primaryPageId || "", 80),
      layout: text(entry?.layout || "workspace", 40),
      libraryId: text(entry?.libraryId || brief?.uiLibraryId || "", 80),
      libraryName: text(entry?.libraryName || brief?.uiLibraryName || "", 120),
      packageName: text(entry?.packageName || brief?.packageName || "", 120),
      tokens: {
        background: text(tokens.background || "#F8F7F3", 24),
        surface: text(tokens.surface || "#FFFFFF", 24),
        surfaceAlt: text(tokens.surfaceAlt || "#FBFAF6", 24),
        text: text(tokens.text || "#171717", 24),
        muted: text(tokens.muted || "#77756E", 24),
        accent: text(tokens.accent || "#111111", 24),
        accentText: text(tokens.accentText || "#FFFFFF", 24),
        border: text(tokens.border || "#D8D5CC", 24),
        soft: text(tokens.soft || "#EFEDE6", 24),
      },
      font: text(entry?.font || "Inter / Noto Sans SC", 120),
      radius: text(entry?.radius || "10px", 20),
      density: DENSITIES.has(String(entry?.density)) ? String(entry.density) : "standard",
      components: Array.isArray(entry?.components) ? entry.components.map((item) => text(item, 80)).filter(Boolean).slice(0, 8) : [],
      sampleRows: Array.isArray(entry?.sampleRows) ? entry.sampleRows.slice(0, 3) : [],
    };
  });
  const engine = {
    provider: engineRaw.provider === "model" ? "model" : "fallback",
    model: text(engineRaw.model, 120),
    status: engineRaw.status === "ready" ? "ready" : "fallback",
    reason: text(engineRaw.reason, 300),
  };
  return {
    version: 3,
    generatedAt: text(raw.generatedAt || new Date().toISOString(), 40),
    directions,
    engine,
  };
}

/** 把方向转成 DesignPreview 可渲染的 design 对象。 */
export function directionPreviewDesign(direction, brief, pageId = "") {
  const page = (brief?.pages || []).find((item) => item.id === (pageId || direction?.pageId))
    || (brief?.pages || []).find((item) => item.id === brief?.primaryPageId)
    || brief?.pages?.[0]
    || {};
  const tokens = direction?.tokens || {};
  return {
    id: direction?.id,
    name: direction?.name,
    title: brief?.projectName || brief?.goal || direction?.name || "Design",
    libraryName: direction?.libraryName || brief?.uiLibraryName || "",
    packageName: direction?.packageName || brief?.packageName || "",
    layout: page.layout || direction?.layout || "workspace",
    pageName: page.name || "",
    eyebrow: page.name || brief?.projectName || "",
    style: { ...tokens, font: direction?.font, radius: direction?.radius },
    tone: tokens.text && /^#(?:0|1|2)/i.test(tokens.text) ? "dark" : "light",
    font: direction?.font,
    density: direction?.density,
    pages: brief?.pages || [],
    navigation: (brief?.pages || []).slice(0, 5).map((item) => ({ id: item.id, name: item.name, route: item.route })),
    components: page.components || direction?.components || [],
    sampleRows: direction?.sampleRows || [],
    headline: page.name || direction?.name,
    primaryAction: "继续",
    searchPlaceholder: "搜索",
  };
}

/** 选中的方向 + 简报 → DesignProject 的 design 形状。 */
export function directionToSourceDesign(direction, brief, pageId = "") {
  const page = (brief?.pages || []).find((item) => item.id === (pageId || direction?.pageId))
    || (brief?.pages || []).find((item) => item.id === brief?.primaryPageId)
    || brief?.pages?.[0]
    || {};
  return {
    ...directionPreviewDesign(direction, brief, pageId),
    id: direction?.id,
    name: direction?.name,
    subtitle: direction?.subtitle,
    description: direction?.description,
    libraryId: direction?.libraryId || brief?.uiLibraryId || "",
    libraryName: direction?.libraryName || brief?.uiLibraryName || "",
    packageName: direction?.packageName || brief?.packageName || "",
    license: "MIT",
    framework: brief?.technologyStack || "",
    density: direction?.density,
    fontMood: direction?.font,
    directionLabel: direction?.name,
    directionDescription: direction?.description,
    referenceId: direction?.id,
    referenceName: direction?.name,
    tone: directionPreviewDesign(direction, brief, pageId).tone,
    layout: page.layout || direction?.layout || "workspace",
    style: { ...(direction?.tokens || {}), font: direction?.font, radius: direction?.radius },
    tokens: { ...(direction?.tokens || {}), font: direction?.font, radius: direction?.radius },
    pages: brief?.pages || [],
    components: page.components || direction?.components || [],
    sampleRows: direction?.sampleRows || [],
    primaryPageId: page.id || "",
  };
}

async function callBackend(command, payload, timeout = 120_000) {
  try {
    const response = await ask(command, payload, timeout);
    if (!response) return { ok: false, error: `${command} 无响应` };
    if (response.error) return { ok: false, error: String(response.error) };
    const data = response.data ?? response;
    if (data?.ok === false) return { ok: false, error: String(data.error || `${command} 失败`) };
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

export async function loadDesignBrief({
  questionId = "",
  goal = "",
  workspacePath = "",
  projectContext = {},
  refresh = false,
  forceFallback = false,
} = {}) {
  const local = inferClientDesignBrief({
    goal,
    tasks: projectContext.tasks || projectContext.frontendTasks || [],
    projectContext,
    projectName: projectContext.projectName || "",
    reason: "桥接不可达，使用本地草稿推断",
  });
  if (!questionId || forceFallback) {
    return { ok: false, brief: normalizeBriefPayload(local), engine: local.engine, scan: null, local: true, error: "", issues: [] };
  }
  const response = await callBackend("uiDesignBrief", {
    questionId,
    goal,
    workspacePath,
    projectContext: { projectName: projectContext.projectName || "" },
    refresh: refresh === true,
    forceFallback: forceFallback === true,
  });
  if (!response.ok || !response.data?.brief) {
    return {
      ok: false,
      brief: normalizeBriefPayload({ ...local, engine: { ...local.engine, reason: response.error || local.engine.reason } }),
      engine: { ...local.engine, reason: response.error || local.engine.reason },
      scan: null,
      local: true,
      error: response.error || "",
      issues: [],
    };
  }
  const brief = normalizeBriefPayload(response.data.brief);
  return {
    ok: true,
    brief,
    engine: response.data.engine || brief.engine,
    scan: response.data.scan || null,
    cached: response.data.cached === true,
    issues: Array.isArray(response.data.issues) ? response.data.issues : [],
    local: false,
    error: "",
  };
}

export async function loadDesignDirections({ questionId = "", brief, refresh = false } = {}) {
  const local = inferClientDesignDirections(brief, "桥接不可达，使用本地同页三方向");
  if (!questionId) {
    return { ok: false, directions: local.directions, engine: local.engine, local: true, error: "" };
  }
  const response = await callBackend("uiDesignDirections", {
    questionId,
    brief,
    refresh: refresh === true,
  });
  if (!response.ok || !response.data?.directions?.length) {
    return {
      ok: false,
      directions: local.directions,
      engine: { ...local.engine, reason: response.error || local.engine.reason },
      local: true,
      error: response.error || "",
    };
  }
  const normalized = normalizeDirectionsPayload(response.data, brief);
  if (normalized.directions.length !== 3) {
    return {
      ok: false,
      directions: local.directions,
      engine: local.engine,
      local: true,
      error: "方向数量不是 3 套",
    };
  }
  return {
    ok: true,
    directions: normalized.directions,
    engine: normalized.engine,
    local: false,
    cached: response.data.cached === true,
    error: "",
  };
}
