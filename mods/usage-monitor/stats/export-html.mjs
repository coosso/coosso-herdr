// Self-contained static HTML dashboard exporter for Usage Monitor.
// Bundles the exact pure analytics/chart/i18n ES modules alongside the frozen
// ledger snapshot, optional Limits snapshot, and inline SVG icons so the
// resulting single .html file works 100% offline with full interactive parity.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_META } from "../shared/chart.js";

const BUNDLE_MODULES = [
  "stats/analytics.js",
  "stats/series.js",
  "stats/projects.js",
  "stats/agents.js",
  "shared/chart.js",
  "shared/i18n.js",
];

function resolveVirtualPath(fromModule, specifier) {
  const baseDir = path.posix.dirname(fromModule);
  return path.posix.normalize(path.posix.join(baseDir, specifier));
}

export function transformEsmToModuleFactory(source, moduleId) {
  const exported = new Set();
  let code = source.replace(
    /^import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']\s*;?/gm,
    (_match, names, specifier) => {
      const target = resolveVirtualPath(moduleId, specifier);
      const destructured = names
        .split(",")
        .map((part) => part.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim())
        .filter(Boolean)
        .map((part) => {
          const alias = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
          return alias ? `${alias[1]}: ${alias[2]}` : part;
        })
        .join(", ");
      return `const { ${destructured} } = __require(${JSON.stringify(target)});`;
    },
  );

  code = code.replace(
    /^export\s+(async\s+function|function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_match, keyword, name) => {
      exported.add(name);
      return `${keyword} ${name}`;
    },
  );

  code = code.replace(/^export\s*\{([^}]+)\}\s*;?/gm, (_match, list) => {
    for (const part of list.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const alias = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(trimmed);
      exported.add(alias ? `${alias[2]}: ${alias[1]}` : trimmed);
    }
    return "";
  });

  const exportList = [...exported].join(", ");
  return `__define(${JSON.stringify(moduleId)}, function(__require) {\n${code}\nreturn { ${exportList} };\n});`;
}

export async function bundleBrowserModules(modDir) {
  const parts = [
    "(function() {",
    "const __factories = Object.create(null);",
    "const __cache = Object.create(null);",
    "function __define(id, fn) { __factories[id] = fn; }",
    "function __require(id) {",
    "  if (__cache[id]) return __cache[id];",
    "  if (!__factories[id]) throw new Error('Missing bundled module: ' + id);",
    "  const mod = __factories[id](__require);",
    "  __cache[id] = mod;",
    "  return mod;",
    "}",
  ];
  for (const rel of BUNDLE_MODULES) {
    const raw = await readFile(path.join(modDir, rel), "utf8");
    parts.push(transformEsmToModuleFactory(raw, rel));
  }
  parts.push("window.__UM_REQUIRE = __require;");
  parts.push("})();");
  return parts.join("\n");
}

/** Normalize a monochrome SVG glyph so CSS `color` tints it identically to GPUI. */
export function normalizeMonoSvg(raw) {
  let s = String(raw ?? "")
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  const start = s.indexOf("<svg");
  if (start > 0) s = s.slice(start);
  if (!s.startsWith("<svg")) return "";
  s = s
    .replace(/\sfill="(?!none\b)[^"]*"/gi, ' fill="currentColor"')
    .replace(/\sfill='(?!none\b)[^']*'/gi, " fill='currentColor'")
    .replace(/\sstroke="(?!none\b)[^"]*"/gi, ' stroke="currentColor"')
    .replace(/\sstroke='(?!none\b)[^']*'/gi, " stroke='currentColor'");
  s = s.replace(/<svg\b([^>]*)>/i, (_match, attrs) => {
    let clean = attrs
      .replace(/\s(?:width|height)="[^"]*"/gi, "")
      .replace(/\s(?:width|height)='[^']*'/gi, "")
      .replace(/\sstyle="[^"]*"/gi, "")
      .replace(/\sstyle='[^']*'/gi, "");
    if (!/\bfill=/i.test(clean)) clean += ' fill="currentColor"';
    return `<svg${clean} aria-hidden="true">`;
  });
  return s;
}

function svgToDataUri(raw) {
  const clean = String(raw ?? "")
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!clean.includes("<svg")) return "";
  return `data:image/svg+xml;base64,${Buffer.from(clean, "utf8").toString("base64")}`;
}

async function readSvgFile(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

export async function collectSvgAssets({ modDir, appHome = null, extraPaths = [] } = {}) {
  const mono = {};
  const color = {};

  // 1. All bundled model/provider logos in mods/usage-monitor/logos/*.svg
  const extraSet = new Set(extraPaths.filter((p) => typeof p === "string" && p.length > 0));
  const logosDir = path.join(modDir, "logos");
  try {
    const entries = await readdir(logosDir);
    for (const file of entries.sort()) {
      if (!file.endsWith(".svg")) continue;
      const raw = await readSvgFile(path.join(logosDir, file));
      if (!raw) continue;
      const norm = normalizeMonoSvg(raw);
      if (norm) mono[file] = norm;
      const modKey = `mods/usage-monitor/logos/${file}`;
      if (extraSet.has(modKey)) {
        const uri = svgToDataUri(raw);
        if (uri) color[modKey] = uri;
      }
    }
  } catch {
    // Logos directory optional in synthetic unit tests.
  }

  // 2. Shipped Herdr agent/provider icons (`icons/*.svg`) + any extra limit icons
  const monoAgentIcons = new Set(
    Object.values(AGENT_META).filter((m) => m.mono).map((m) => m.icon),
  );
  monoAgentIcons.add("icons/agent.svg");
  const colorAgentIcons = new Set(
    Object.values(AGENT_META).filter((m) => !m.mono).map((m) => m.icon),
  );
  const iconPaths = new Set([
    ...monoAgentIcons,
    ...colorAgentIcons,
    ...extraSet,
  ]);

  const candidateDirs = [appHome, path.resolve(modDir, "../..")].filter(Boolean);
  for (const rel of iconPaths) {
    if (mono[rel] || color[rel]) continue;
    let raw = null;
    if (rel.startsWith("mods/usage-monitor/")) {
      raw = await readSvgFile(path.join(modDir, rel.slice("mods/usage-monitor/".length)));
    } else {
      for (const root of candidateDirs) {
        raw = await readSvgFile(path.join(root, rel));
        if (raw) break;
      }
    }
    if (!raw) continue;
    const needMono = monoAgentIcons.has(rel) || extraSet.has(rel);
    const needColor = colorAgentIcons.has(rel) || extraSet.has(rel);
    if (needMono) {
      const norm = normalizeMonoSvg(raw);
      if (norm) mono[rel] = norm;
    }
    if (needColor) {
      const uri = svgToDataUri(raw);
      if (uri) color[rel] = uri;
    }
  }

  return { mono, color };
}

export function escapeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function escapeInlineScript(code) {
  return String(code ?? "").replace(/<\/(script)/gi, "<\\/$1");
}

function escapeHtmlAttr(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function compactRowForExport(row) {
  if (!row || typeof row !== "object") return row;
  const out = {
    day: row.day,
    session: row.session,
    harness: row.harness,
    provider: row.provider,
    model: row.model,
    machine: row.machine ?? null,
    project: row.project ?? null,
    tokens: row.tokens,
    messages: row.messages ?? 0,
    cost: row.cost ?? 0,
  };
  if (row.activeMs) out.activeMs = row.activeMs;
  if (row.longestTaskMs) out.longestTaskMs = row.longestTaskMs;
  if (row.firstMs) out.firstMs = row.firstMs;
  if (row.lastMs) out.lastMs = row.lastMs;
  if (row.busyMs) out.busyMs = row.busyMs;
  if (row.hourly && typeof row.hourly === "object" && Object.keys(row.hourly).length > 0) {
    out.hourly = row.hourly;
  }
  return out;
}

export async function buildDashboardHtml(
  { snapshot, limits = null, initial = {}, exportedAt = new Date().toISOString(), zone = null },
  { modDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), appHome = null } = {},
) {
  const extraPaths = [];
  for (const section of limits?.sections ?? []) {
    for (const card of section?.cards ?? []) {
      if (card?.icon) extraPaths.push(card.icon);
    }
  }

  const [bundleJs, appCss, appJs, assets] = await Promise.all([
    bundleBrowserModules(modDir),
    readFile(path.join(modDir, "stats/export-html.css"), "utf8"),
    readFile(path.join(modDir, "stats/export-html-app.js"), "utf8"),
    collectSvgAssets({ modDir, appHome, extraPaths }),
  ]);

  const staticSnapshot = {
    version: snapshot?.version ?? 1,
    generatedAt: snapshot?.generatedAt ?? exportedAt,
    lastScanAt: snapshot?.lastScanAt ?? null,
    lastCompletedScanAt: snapshot?.lastCompletedScanAt ?? null,
    config: snapshot?.config ?? {},
    machines: Array.isArray(snapshot?.machines) ? snapshot.machines : [],
    remoteTimeZone: snapshot?.remoteTimeZone ?? null,
    rows: Array.isArray(snapshot?.rows) ? snapshot.rows.map(compactRowForExport) : [],
  };

  const payload = {
    version: 1,
    kind: "usage-monitor-static-export",
    exportedAt,
    snapshot: staticSnapshot,
    limits: limits && Array.isArray(limits.sections) ? limits : null,
    // The page shows dates in the statistics time zone, not the reader's.
    zone: zone && Array.isArray(zone.table) ? { id: zone.id, table: zone.table } : null,
    initial,
    assets,
  };

  const lang = initial?.lang === "zh" ? "zh-CN" : "en";
  const title = initial?.lang === "zh" ? "Usage Monitor · 用量报告" : "Usage Monitor · Usage Report";

  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtmlAttr(title)}</title>`,
    `<style>\n${appCss}\n</style>`,
    "</head>",
    "<body>",
    '<div id="um-root"></div>',
    '<div id="um-tooltip" class="um-tooltip" role="tooltip" hidden></div>',
    `<script id="um-data" type="application/json">${escapeInlineJson(payload)}</script>`,
    `<script>\n${escapeInlineScript(bundleJs)}\n</script>`,
    `<script>\n${escapeInlineScript(appJs)}\n</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
