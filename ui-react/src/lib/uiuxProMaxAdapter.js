/**
 * UIUXProMax 官方设计数据适配层。
 *
 * 数据来自固定提交的本地快照，不伪装成每次在线拉取。这里只负责：
 *   · 根据本轮功能/项目上下文选择产品类型；
 *   · 读取官方推荐的样式、配色、字体和无障碍规则；
 *   · 把来源与版本附到每一套生成方案。
 */
import snapshot from "../data/uiuxpro/snapshot.json";

const UIUXPRO_MAX_PROVENANCE = Object.freeze({ ...snapshot.provenance });

const PRODUCT_HINTS = [
  [/分析|数据|指标|报表|监控|大屏|dashboard|analytics/i, "Analytics Dashboard"],
  [/财务|余额|账单|支付|交易|金融|fintech|billing/i, "Financial Dashboard"],
  [/任务|协作|团队|项目|工作台|待办|productivity|workspace|team|todo/i, "Productivity Tool"],
  [/登录|认证|账号|login|auth|signin/i, "SaaS (General)"],
  [/电商|商品|订单|商城|购物|e-?commerce|shop|store/i, "E-commerce"],
  [/医疗|健康|health|medical|clinic/i, "Healthcare App"],
  [/教育|学习|课程|education|learning/i, "Educational App"],
  [/政府|公共|政务|government|public/i, "Government/Public Service"],
  [/ai|聊天|智能体|chatbot|agent/i, "AI/Chatbot Platform"],
];

function words(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#+.-]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function scoreText(haystack, needles) {
  const text = String(haystack ?? "").toLowerCase();
  return (needles || []).reduce((score, needle) => {
    const token = String(needle || "").toLowerCase().trim();
    if (!token) return score;
    if (text.includes(token)) return score + Math.max(2, token.length);
    return score;
  }, 0);
}

function chooseProduct(prompt, project) {
  const text = [
    prompt,
    project?.projectName,
    project?.summary,
    project?.contextLine,
    ...(project?.featureNames || []),
  ].join("\n");
  let hintedType = "";
  let bestHint = 0;
  for (const [pattern, type] of PRODUCT_HINTS) {
    if (!pattern.test(text)) continue;
    const score = words(String(text).match(pattern)?.[0] || "").join(" ").length;
    if (score >= bestHint) {
      bestHint = score;
      hintedType = type;
    }
  }
  const ranked = snapshot.products
    .map((product) => {
      let score = scoreText(text, product.keywords);
      if (hintedType && product.productType === hintedType) score += 100;
      if (product.productType.toLowerCase().split(/\W+/).some((word) => text.toLowerCase().includes(word) && word.length > 3)) {
        score += 8;
      }
      return { product, score };
    })
    .sort((a, b) => b.score - a.score || Number(a.product.id) - Number(b.product.id));
  return ranked[0]?.product || snapshot.products[0];
}

function styleByName(name) {
  const wanted = String(name || "").trim().toLowerCase();
  return snapshot.styles.find((style) => style.name.toLowerCase() === wanted)
    || snapshot.styles.find((style) => style.aliases.some((alias) => alias.toLowerCase() === wanted))
    || null;
}

function chooseStyles(prompt, product, count) {
  const primaryNames = String(product?.primaryStyle || "")
    .split("+")
    .map((item) => item.trim())
    .filter(Boolean);
  const candidates = [
    ...primaryNames,
    ...(product?.secondaryStyles || []).flatMap((item) => item.split("+").map((value) => value.trim())),
  ];
  const selected = [];
  for (const name of candidates) {
    const style = styleByName(name);
    if (style && !selected.some((item) => item.id === style.id)) selected.push(style);
    if (selected.length >= count) break;
  }
  const text = `${prompt}\n${product?.keywords?.join(" ")}`;
  const remaining = snapshot.styles
    .filter((style) => style.status === "active")
    .filter((style) => !selected.some((item) => item.id === style.id))
    .map((style) => ({
      style,
      score: scoreText(`${style.name} ${style.keywords.join(" ")} ${style.bestFor}`, words(text)),
    }))
    .sort((a, b) => b.score - a.score || Number(a.style.id) - Number(b.style.id));
  for (const row of remaining) {
    if (selected.length >= count) break;
    selected.push(row.style);
  }
  return selected;
}

function choosePalette(product) {
  return snapshot.palettes.find((palette) => palette.productType === product?.productType)
    || snapshot.palettes[0];
}

function chooseTypography(prompt, styles) {
  const text = [
    prompt,
    ...styles.flatMap((style) => [style.name, style.keywords.join(" "), style.bestFor]),
  ].join(" ");
  return snapshot.typography
    .map((pairing) => ({
      pairing,
      score: scoreText(`${pairing.name} ${pairing.mood.join(" ")} ${pairing.bestFor}`, words(text)),
    }))
    .sort((a, b) => b.score - a.score || Number(a.pairing.id) - Number(b.pairing.id))[0]?.pairing
    || snapshot.typography[0];
}

function chooseGuidelines(prompt, product, styles) {
  const keywords = new Set([
    ...words(prompt),
    ...words(product?.productType),
    ...styles.flatMap((style) => style.keywords.map((keyword) => keyword.toLowerCase())),
  ]);
  return snapshot.uxGuidelines
    .filter((row) => /web|all|universal|desktop/i.test(row.platform || "") || !row.platform)
    .map((row) => ({
      row,
      score: [...keywords].reduce(
        (score, keyword) => score + (keyword.length > 2 && `${row.category} ${row.issue} ${row.description}`.toLowerCase().includes(keyword) ? 1 : 0),
        0,
      ) + (row.severity === "Critical" ? 2 : row.severity === "High" ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score || Number(a.row.id) - Number(b.row.id))
    .slice(0, 6)
    .map(({ row }) => row);
}

function rgbaTone(background) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(background || ""));
  if (!match) return "light";
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 < 120 ? "dark" : "light";
}

const CSS_PROPERTY_MAP = {
  "border-radius": "borderRadius",
  "box-shadow": "boxShadow",
  "backdrop-filter": "backdropFilter",
  "-webkit-backdrop-filter": "WebkitBackdropFilter",
  background: "background",
  "background-color": "backgroundColor",
  color: "color",
  "font-family": "fontFamily",
  "font-weight": "fontWeight",
  "font-size": "fontSize",
  border: "border",
  transition: "transition",
  transform: "transform",
  filter: "filter",
  opacity: "opacity",
  "mix-blend-mode": "mixBlendMode",
  "text-shadow": "textShadow",
  "letter-spacing": "letterSpacing",
  gap: "gap",
  padding: "padding",
  "max-width": "maxWidth",
  display: "display",
  "text-transform": "textTransform",
};

function parseCssProperties(source) {
  const result = {};
  const text = String(source || "");
  const pattern = /([\w-]+)\s*:\s*([^,;]+?)(?=\s*[,;]|\s+[\w-]+\s*:|$)/g;
  for (const match of text.matchAll(pattern)) {
    const property = CSS_PROPERTY_MAP[match[1].trim().toLowerCase()];
    if (property) result[property] = match[2].trim();
  }
  return result;
}

function extractColors(source) {
  return [...new Set(
    String(source || "").match(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi)
      || [],
  )].slice(0, 8);
}

function backgroundGradient(colors) {
  if (!colors.length) return "linear-gradient(135deg, #f5f7fa, #c3cfe2)";
  if (colors.length === 1) return `linear-gradient(135deg, ${colors[0]}22, ${colors[0]}11)`;
  return `linear-gradient(135deg, ${colors[0]}22, ${colors[1]}11)`;
}

export function getUiuxProMaxStatus() {
  return {
    ready:
      snapshot.provenance.license === "MIT"
      && snapshot.provenance.commit
      && snapshot.counts.styles > 0
      && snapshot.counts.products > 0,
    provenance: UIUXPRO_MAX_PROVENANCE,
    counts: snapshot.counts,
  };
}

export function getUiuxProMaxCatalog({ query = "", limit = 200 } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const rows = snapshot.styles.filter((style) => {
    if (!q) return true;
    return [
      style.name,
      style.type,
      style.status,
      style.keywords.join(" "),
      style.aliases.join(" "),
      style.bestFor,
      style.doNotUseFor,
      style.eraOrigin,
      style.primaryColors,
      style.secondaryColors,
    ].join(" ").toLowerCase().includes(q);
  });
  const max = Math.max(1, Math.min(200, Number(limit) || 200));
  return {
    status: getUiuxProMaxStatus(),
    total: rows.length,
    allTotal: snapshot.styles.length,
    styles: rows.slice(0, max).map((style) => {
      const extractedColors = extractColors(`${style.primaryColors} ${style.secondaryColors}`);
      return {
        ...style,
        id: `uiuxpro-${style.id}`,
        extractedColors,
        cssProperties: parseCssProperties(style.cssKeywords),
        accentColor: extractedColors[0] || "#3b82f6",
        backgroundGradient: backgroundGradient(extractedColors),
        provenance: UIUXPRO_MAX_PROVENANCE,
      };
    }),
  };
}

function selectUiuxProMaxRecommendation({ prompt = "", project = {}, count = 3 } = {}) {
  const product = chooseProduct(prompt, project);
  const styles = chooseStyles(prompt, product, Math.max(1, count));
  return {
    product,
    styles,
    palette: choosePalette(product),
    typography: chooseTypography(prompt, styles),
    guidelines: chooseGuidelines(prompt, product, styles),
    provenance: UIUXPRO_MAX_PROVENANCE,
  };
}

export function applyUiuxProMax(proposals, context = {}) {
  if (!getUiuxProMaxStatus().ready || !Array.isArray(proposals)) return proposals;
  const recommendation = selectUiuxProMaxRecommendation({
    ...context,
    count: proposals.length,
  });
  return proposals.map((design, index) => {
    const styleRow = recommendation.styles[index] || recommendation.styles[0];
    const palette = recommendation.palette;
    const typography = recommendation.typography;
    const source = {
      ...recommendation.provenance,
      relationship: "official-data-derived",
      productType: recommendation.product.productType,
      styleId: styleRow.id,
      styleName: styleRow.name,
    };
    return {
      ...design,
      name: `${design.name} · ${styleRow.name}`,
      kitName: styleRow.name,
      kitMood: styleRow.keywords.join(" · "),
      directionLabel: styleRow.name,
      directionDescription: `${styleRow.bestFor}。${styleRow.effects}`,
      audience: styleRow.bestFor,
      fontMood: `${typography.headingFont} / ${typography.bodyFont} · ${typography.name}`,
      style: {
        ...(design.style || {}),
        name: styleRow.name,
        background: palette.background,
        surface: palette.card,
        surfaceAlt: palette.muted,
        text: palette.foreground,
        muted: palette.mutedForeground,
        accent: palette.accent,
        accentText: palette.onAccent,
        border: palette.border,
        soft: palette.secondary,
        tone: rgbaTone(palette.background),
      },
      tags: [...new Set([...(design.tags || []), "UIUXProMax", styleRow.name])],
      source,
      uiuxProMax: {
        sourceLabel: recommendation.provenance.sourceLabel,
        productType: recommendation.product.productType,
        productKeywords: recommendation.product.keywords,
        styleId: styleRow.id,
        styleName: styleRow.name,
        styleKeywords: styleRow.keywords,
        styleBestFor: styleRow.bestFor,
        paletteKey: recommendation.product.productType,
        typographyId: typography.id,
        typographyName: typography.name,
        headingFont: typography.headingFont,
        bodyFont: typography.bodyFont,
        guidelines: recommendation.guidelines,
        provenance: recommendation.provenance,
      },
    };
  });
}
