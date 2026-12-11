// Client-side interactive renderer for Usage Monitor's self-contained HTML export.
// Runs offline via file:// with zero external dependencies using the exact bundled
// analytics, series, projects, agents, chart, and i18n modules.
(function () {
  "use strict";

  const analytics = window.__UM_REQUIRE("stats/analytics.js");
  const projectsMod = window.__UM_REQUIRE("stats/projects.js");
  const agentsMod = window.__UM_REQUIRE("stats/agents.js");
  const chart = window.__UM_REQUIRE("shared/chart.js");
  const i18n = window.__UM_REQUIRE("shared/i18n.js");

  const {
    PALETTES,
    THIS_COMPUTER,
    dayLabel,
    deriveDashboard,
    filterRowsByMachine,
    formatCompact,
    formatCost,
    formatCostCompact,
    formatDuration,
    formatHitRate,
    formatInt,
    formatTimestamp,
    heatmapTooltip,
    initials,
    leaderboard,
    machineFilterValue,
    machineLabel,
    monthLabel,
    normalizeConfig,
    periodRange,
    projectName,
    todayKey,
    weekdayLabels,
  } = analytics;
  const { deriveProjects, isRollupSession, projectList } = projectsMod;
  const { agentList, deriveAgents } = agentsMod;
  const {
    OTHER_CHART_COLOR,
    TOKEN_PART_COLORS,
    agentColor,
    agentColorMap,
    agentDisplayName,
    agentIconSpec,
    chartBucketTitle,
    chartXLabel,
    modelColorMap,
    projectColorMap,
  } = chart;
  const {
    formatTooltipNumber,
    localizeLimitStatus,
    localizeTickHint,
    localizeTimeLeft,
    localizeWindowLabel,
    modelDisplayName,
    rangeLabel,
    tr,
    weeksSpanLabel,
    windowTotalLabel,
  } = i18n;

  const DATA = JSON.parse(document.getElementById("um-data").textContent);
  const SNAPSHOT = DATA.snapshot || { rows: [], config: {}, machines: [] };
  const LIMITS = DATA.limits || null;
  const ASSETS = DATA.assets || { mono: {}, color: {} };
  const INIT = DATA.initial || {};
  const BASE_CONFIG = normalizeConfig(SNAPSHOT.config || {});
  const ANCHOR_NOW_MS = Date.parse(DATA.exportedAt) || Date.now();
  // Dates read in the statistics time zone, wherever the page is opened.
  if (DATA.zone && Array.isArray(DATA.zone.table)) analytics.setZoneTable(DATA.zone.table);
  const ANCHOR_TODAY = INIT.today || todayKey(new Date(ANCHOR_NOW_MS));

  const AGENTS_PAGE_SIZE = 6;
  const PROJECTS_PAGE_SIZE = 6;
  const MAX_FACET_OPTIONS = 250;

  const HEAT_COLORS = {
    blue: {
      dark: ["#0e3a5c", "#1063a3", "#1e90e8", "#5cc8ff"],
      light: ["#cfe8ff", "#7cc2ff", "#2589f5", "#0b5ed7"],
    },
    green: {
      dark: ["#0f3d24", "#15733e", "#1fb45a", "#52f08a"],
      light: ["#cef8dc", "#74e59e", "#1db954", "#0e7a3a"],
    },
    purple: {
      dark: ["#2d1a5e", "#5625b8", "#8442f5", "#c084fc"],
      light: ["#e8ddff", "#be9eff", "#8442f5", "#5b21b6"],
    },
  };

  const PROVIDER_LOGO_FILES = {
    openai: "openai.svg",
    anthropic: "anthropic.svg",
    google: "googlegemini.svg",
    gemini: "googlegemini.svg",
    deepseek: "deepseek.svg",
    xai: "xai.svg",
    meta: "meta.svg",
    mistral: "mistralai.svg",
    aws: "amazonaws.svg",
    amazon: "amazonaws.svg",
    bedrock: "amazonaws.svg",
    opencode: "opencode.svg",
    ollama: "ollama.svg",
    zhipu: "zhipu.svg",
    zai: "zhipu.svg",
  };

  const MODEL_LOGO_PATTERNS = [
    [/claude/i, "anthropic.svg"],
    [/gpt|\bo[1-9]/i, "openai.svg"],
    [/gemini/i, "googlegemini.svg"],
    [/deepseek/i, "deepseek.svg"],
    [/grok/i, "xai.svg"],
    [/mistral|mixtral|codestral/i, "mistralai.svg"],
    [/ollama/i, "ollama.svg"],
    [/llama/i, "meta.svg"],
    [/\bglm\b|glm[-_.]?\d|chatglm/i, "zhipu.svg"],
  ];

  const CHEVRON_DOWN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>';
  const CHEVRON_RIGHT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';

  const state = {
    lang: INIT.lang === "zh" ? "zh" : "en",
    dark: INIT.dark !== false,
    includeCache: INIT.includeCache !== undefined ? Boolean(INIT.includeCache) : BASE_CONFIG.includeCache !== false,
    folded: new Set(Array.isArray(INIT.folded) ? INIT.folded : []),
    openMenu: null,
    machineFilter: INIT.machineFilter || "all",
    modelMachineFilter: INIT.modelMachineFilter || "all",
    agentMachineFilter: INIT.agentMachineFilter || "all",
    projectMachineFilter: INIT.projectMachineFilter || "all",
    period: INIT.period || "all",
    heatmapMode: INIT.heatmapMode || "daily",
    selectedDay: INIT.selectedDay || ANCHOR_TODAY,
    modelMetric: INIT.modelMetric || "tokens",
    filters: {
      source: INIT.filters?.source || "all",
      provider: INIT.filters?.provider || "all",
      model: INIT.filters?.model || "all",
    },
    leaderboardPage: 0,
    agentPeriod: INIT.agentPeriod || "all",
    agentMetric: INIT.agentMetric || "tokens",
    agentProjectFilter: INIT.agentProjectFilter || "all",
    agent: INIT.agent || null,
    agentsPage: 0,
    agentDetailView: "overview",
    agentProjectsPage: 0,
    agentModelsPage: 0,
    agentSessionsPage: 0,
    projectPeriod: INIT.projectPeriod || "all",
    projectMetric: INIT.projectMetric || "tokens",
    projectAgentFilter: INIT.projectAgentFilter || "all",
    project: INIT.project || null,
    projectsPage: 0,
    projectDetailView: "overview",
    projectAgentsPage: 0,
    projectModelsPage: 0,
    projectSessionAgent: "all",
    projectSessionsPage: 0,
  };

  // --- Theme management ---
  const THEME_VAR_MAP = {
    canvas: "--canvas",
    card: "--card",
    secondary: "--secondary",
    muted: "--muted",
    subtle: "--subtle",
    selected: "--selected",
    popover: "--popover",
    border: "--border",
    text: "--text",
    mutedForeground: "--muted-fg",
    dim: "--dim",
    accent: "--accent",
    done: "--done",
    warn: "--warn",
    destructive: "--destructive",
  };

  function applyTheme() {
    const root = document.documentElement;
    if (state.dark) {
      root.removeAttribute("data-theme");
      if (INIT.dark !== false && INIT.theme && typeof INIT.theme === "object") {
        for (const [k, cssVar] of Object.entries(THEME_VAR_MAP)) {
          if (typeof INIT.theme[k] === "string" && INIT.theme[k]) root.style.setProperty(cssVar, INIT.theme[k]);
        }
      }
    } else {
      for (const cssVar of Object.values(THEME_VAR_MAP)) root.style.removeProperty(cssVar);
      root.setAttribute("data-theme", "light");
      if (INIT.dark === false && INIT.theme && typeof INIT.theme === "object") {
        for (const [k, cssVar] of Object.entries(THEME_VAR_MAP)) {
          if (typeof INIT.theme[k] === "string" && INIT.theme[k]) root.style.setProperty(cssVar, INIT.theme[k]);
        }
      }
    }
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
    document.title = state.lang === "zh" ? "Usage Monitor · 用量报告" : "Usage Monitor · Usage Report";
  }

  // --- Lightweight DOM builder ---
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [key, val] of Object.entries(props)) {
        if (val === null || val === undefined || val === false) continue;
        if (key === "class") el.className = val;
        else if (key === "style" && typeof val === "object") Object.assign(el.style, val);
        else if (key === "tip") el.setAttribute("data-tip", String(val));
        else if (key === "html") el.innerHTML = val;
        else if (key === "disabled") el.disabled = Boolean(val);
        else if (key.startsWith("on") && typeof val === "function") {
          el.addEventListener(key.slice(2).toLowerCase(), val);
        } else {
          el.setAttribute(key, String(val));
        }
      }
    }
    const append = (child) => {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) {
        for (const c of child) append(c);
      } else if (child instanceof Node) {
        el.appendChild(child);
      } else {
        el.appendChild(document.createTextNode(String(child)));
      }
    };
    append(children);
    return el;
  }

  // --- Instant floating tooltip ---
  const tipEl = document.getElementById("um-tooltip");
  let activeTipTarget = null;

  function positionTooltip(x, y) {
    if (!tipEl || tipEl.hidden) return;
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = tipEl.getBoundingClientRect();
    let left = x + 12;
    let top = y + 14;
    if (left + rect.width + pad > vw) left = Math.max(pad, x - rect.width - 12);
    if (top + rect.height + pad > vh) top = Math.max(pad, y - rect.height - 12);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  }

  function hideTooltip() {
    activeTipTarget = null;
    if (tipEl) tipEl.hidden = true;
  }

  document.addEventListener("pointerover", (e) => {
    const target = e.target?.closest?.("[data-tip]");
    if (!target) {
      if (activeTipTarget) hideTooltip();
      return;
    }
    const text = target.getAttribute("data-tip");
    if (!text) {
      hideTooltip();
      return;
    }
    activeTipTarget = target;
    tipEl.textContent = text;
    tipEl.hidden = false;
    positionTooltip(e.clientX, e.clientY);
  });

  document.addEventListener("pointermove", (e) => {
    if (!activeTipTarget || tipEl.hidden) return;
    const target = e.target?.closest?.("[data-tip]");
    if (!target) {
      hideTooltip();
      return;
    }
    if (target !== activeTipTarget) {
      activeTipTarget = target;
      tipEl.textContent = target.getAttribute("data-tip") || "";
    }
    positionTooltip(e.clientX, e.clientY);
  });

  document.addEventListener("pointerout", (e) => {
    if (!e.relatedTarget || !e.relatedTarget.closest?.("[data-tip]")) hideTooltip();
  });

  window.addEventListener("scroll", hideTooltip, { passive: true });
  document.addEventListener("click", (e) => {
    hideTooltip();
    if (state.openMenu && !e.target?.closest?.(".um-menu-wrap")) {
      state.openMenu = null;
      render();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.openMenu) {
      state.openMenu = null;
      render();
    }
  });

  // --- Helpers matching viz.js & controller.js ---


  function stamp(ms, lang) {
    if (!ms) return "—";
    return `${dayLabel(analytics.dayKeyAt(ms), { lang })} ${analytics.clockAt(ms)}`;
  }

  function since(ms, lang) {
    if (!ms) return "—";
    const minutes = Math.max(0, Math.round((ANCHOR_NOW_MS - ms) / 60_000));
    const zh = lang === "zh";
    if (minutes < 1) return zh ? "刚刚" : "just now";
    if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days <= 7) return zh ? `${days} 天前` : `${days}d ago`;
    return dayLabel(analytics.dayKeyAt(ms), { lang });
  }

  function sharePct(share) {
    const n = Number(share);
    if (!Number.isFinite(n) || n <= 0) return "0%";
    const pct = n * 100;
    if (pct < 0.1) return "<0.1%";
    if (pct < 10) return `${pct.toFixed(1)}%`;
    return `${Math.round(pct)}%`;
  }

  function projectDisplayLabel(project, lang) {
    if (!project) return "—";
    const s = tr(lang);
    if (project.kind === "home" || project.key === "~") return s("projHomeLabel");
    if (project.kind === "scratch" || project.key === "codex-chats") return s("projCodexChatsLabel");
    if (project.kind === "temp" || project.key === "temp") return s("projTempLabel");
    return project.name || project.key || s("unknownProject");
  }

  function providerLogoFile(provider) {
    const key = String(provider ?? "").toLowerCase().trim();
    if (!key || key === "unknown" || key === "unknown provider") return null;
    if (PROVIDER_LOGO_FILES[key]) return PROVIDER_LOGO_FILES[key];
    for (const [prefix, file] of Object.entries(PROVIDER_LOGO_FILES)) {
      if (key.startsWith(prefix)) return file;
    }
    return null;
  }

  function modelLogoFile(model) {
    const key = String(model ?? "").toLowerCase().trim();
    if (!key || key === "unknown" || key === "unknown model") return null;
    const candidates = key.includes("/") ? [key.split("/").at(-1), key] : [key];
    for (const candidate of candidates) {
      for (const [pattern, file] of MODEL_LOGO_PATTERNS) {
        if (pattern.test(candidate)) return file;
      }
    }
    return null;
  }

  function usageLogoFile(model, provider) {
    return modelLogoFile(model) || providerLogoFile(provider);
  }

  function monoSvgEl(key, size, color) {
    const raw = ASSETS.mono[key]
      || (typeof key === "string" && key.startsWith("mods/usage-monitor/logos/")
        ? ASSETS.mono[key.slice("mods/usage-monitor/logos/".length)]
        : null);
    if (!raw) return null;
    return h("span", {
      class: "um-svg",
      style: { width: `${size}px`, height: `${size}px`, color: color || "var(--muted-fg)" },
      html: raw,
    });
  }

  function logoEl(model, provider, size = 12) {
    const file = usageLogoFile(model, provider);
    if (!file) return null;
    return monoSvgEl(file, size, "var(--muted-fg)");
  }

  function agentIconEl(id, size, { tinted = false } = {}) {
    const spec = agentIconSpec(id);
    if (spec.mono) {
      const svgNode = monoSvgEl(spec.path, size, tinted ? spec.color : "var(--muted-fg)");
      if (svgNode) return svgNode;
    } else if (ASSETS.color[spec.path]) {
      return h("img", {
        class: "um-img-icon",
        src: ASSETS.color[spec.path],
        alt: "",
        style: { width: `${size}px`, height: `${size}px` },
      });
    }
    return h("span", {
      class: "um-dot",
      style: { width: `${Math.max(7, Math.round(size * 0.65))}px`, height: `${Math.max(7, Math.round(size * 0.65))}px`, background: spec.color },
    });
  }

  function limitIconEl(card, size = 13) {
    const path = card.icon || "";
    if (card.mono) {
      const el = monoSvgEl(path, size, "var(--text)");
      if (el) return el;
    } else if (ASSETS.color[path]) {
      return h("img", {
        class: "um-img-icon",
        src: ASSETS.color[path],
        alt: "",
        style: { width: `${size}px`, height: `${size}px` },
      });
    }
    return h("span", { class: "um-dot", style: { background: "var(--accent)" } });
  }

  function formatMetricValue(value, metric, lang) {
    if (metric === "cost") return formatCost(value);
    if (metric === "active") return formatDuration(value, lang);
    return formatCompact(value, lang);
  }

  function formatMetricAxis(value, metric, lang) {
    if (!value || value <= 0) return metric === "cost" ? "$0" : "0";
    if (metric === "cost") return formatCostCompact(value, lang);
    if (metric === "active") return formatDuration(value, lang);
    return formatCompact(value, lang);
  }

  function formatMetricWithUnit(value, metric, lang, { turnsLabel = false } = {}) {
    const s = tr(lang);
    if (metric === "cost") return formatCost(value);
    if (metric === "active") return formatDuration(value, lang);
    if (metric === "requests") return `${formatCompact(value, lang)} ${turnsLabel ? s("unitTurns") : s("unitRequests")}`;
    return `${formatCompact(value, lang)} ${s("unitTokens")}`;
  }

  function formatMetricTooltip(value, metric, lang, { turnsLabel = false } = {}) {
    const s = tr(lang);
    if (metric === "cost") return formatCost(value);
    if (metric === "active") return formatDuration(value, lang);
    if (metric === "requests") return `${formatTooltipNumber(value, lang)} ${turnsLabel ? s("unitTurns") : s("unitRequests")}`;
    return `${formatTooltipNumber(value, lang)} ${s("unitTokens")}`;
  }

  function paginate(items, page = 0, pageSize = 8) {
    const list = Array.isArray(items) ? items : [];
    const size = Math.max(1, Math.floor(Number(pageSize) || 1));
    const totalPages = Math.max(1, Math.ceil(list.length / size));
    const safePage = Math.max(0, Math.min(totalPages - 1, Math.floor(Number(page) || 0)));
    const start = safePage * size;
    return {
      items: list.slice(start, start + size),
      page: safePage,
      totalPages,
      totalItems: list.length,
      start,
      end: Math.min(list.length, start + size),
    };
  }

  function heatColor(level, palette) {
    if (level <= 0) return null;
    const set = HEAT_COLORS[palette] || HEAT_COLORS.blue;
    return (state.dark ? set.dark : set.light)[Math.min(3, level - 1)];
  }

  function changeColor(change) {
    if (change?.kind === "up") return "var(--done)";
    if (change?.kind === "down") return "var(--destructive)";
    if (change?.kind === "new") return "var(--accent)";
    return "var(--dim)";
  }

  function levelColor(level) {
    if (level === "hot") return "var(--destructive)";
    if (level === "warn") return "var(--warn)";
    return "var(--done)";
  }

  function deriveOverviewQuick(rows, includeCache) {
    const modelBoard = leaderboard(rows, null, { groupBy: "model", metric: "tokens", includeCache, limit: 5 });
    const { list: allAgents, totalValue: totalAgentTokens } = agentList(rows, includeCache, "tokens");
    const eventRows = (rows || []).filter((row) => !isRollupSession(row.session));
    const { list: allProjects, attributedTotal: totalProjectTokens } = projectList(eventRows, includeCache, "tokens");
    return {
      modelCount: modelBoard.totalGroups,
      totalModelTokens: modelBoard.totalTokens,
      topModels: modelBoard.entries.map((m) => ({
        name: m.name,
        provider: m.provider,
        tokens: m.tokens,
        cost: m.cost,
        requests: m.requests,
        sessions: m.sessions,
        share: m.share,
      })),
      agentCount: allAgents.length,
      totalAgentTokens,
      topAgents: allAgents.slice(0, 5).map((a) => ({
        id: a.id,
        tokens: a.tokens,
        cost: a.cost,
        requests: a.requests,
        sessions: a.sessions,
        busyMs: a.busyMs,
        share: a.share,
      })),
      projectCount: allProjects.length,
      totalProjectTokens,
      topProjects: allProjects.slice(0, 5).map((p) => ({
        key: p.key,
        name: p.name,
        kind: p.kind,
        agents: p.agents.slice(0, 3),
        tokens: p.tokens,
        cost: p.cost,
        requests: p.requests,
        sessions: p.sessions,
        busyMs: p.busyMs,
        lastMs: p.lastMs,
        share: p.share,
      })),
    };
  }

  function computeDashboard() {
    const effectiveConfig = { ...BASE_CONFIG, includeCache: state.includeCache };
    const snap = { ...SNAPSHOT, config: effectiveConfig };
    const filters = state.machineFilter === "all"
      ? state.filters
      : { ...state.filters, machine: state.machineFilter };
    const dashboard = deriveDashboard(snap, {
      filters,
      period: state.period,
      heatmapMode: state.heatmapMode,
      modelMetric: state.modelMetric,
      modelMachine: state.modelMachineFilter,
      selectedDay: state.selectedDay,
      today: ANCHOR_TODAY,
    });
    const allRows = Array.isArray(snap.rows) ? snap.rows : [];
    const agentRows = state.agentMachineFilter && state.agentMachineFilter !== "all"
      ? filterRowsByMachine(allRows, state.agentMachineFilter)
      : dashboard.rows;
    const projectRows = state.projectMachineFilter && state.projectMachineFilter !== "all"
      ? filterRowsByMachine(allRows, state.projectMachineFilter)
      : dashboard.rows;

    dashboard.agents = deriveAgents(agentRows, {
      today: dashboard.today,
      period: state.agentPeriod,
      metric: state.agentMetric,
      project: state.agentProjectFilter,
      selected: state.agent,
      includeCache: dashboard.includeCache,
      weekStartsOn: effectiveConfig.weekStartsOn,
    });
    dashboard.projects = deriveProjects(projectRows, {
      today: dashboard.today,
      period: state.projectPeriod,
      metric: state.projectMetric,
      agent: state.projectAgentFilter,
      selected: state.project,
      includeCache: dashboard.includeCache,
      weekStartsOn: effectiveConfig.weekStartsOn,
    });
    dashboard.overviewQuick = deriveOverviewQuick(dashboard.rows, dashboard.includeCache);
    return dashboard;
  }

  function machineList(derived) {
    const source = Array.isArray(derived?.machines)
      ? derived.machines
      : Array.isArray(SNAPSHOT.machines)
        ? SNAPSHOT.machines
        : [];
    const list = [...source];
    if (!list.some((m) => m?.name === null)) list.unshift({ name: null });
    const known = new Set(list.map((m) => m?.name));
    for (const row of SNAPSHOT.rows || []) {
      if (row?.machine && !known.has(row.machine)) {
        list.push({ name: row.machine });
        known.add(row.machine);
      }
    }
    return list;
  }

  function hasMachineSwitcher(derived) {
    return machineList(derived).length > 1
      || state.machineFilter !== "all"
      || state.modelMachineFilter !== "all"
      || state.agentMachineFilter !== "all"
      || state.projectMachineFilter !== "all";
  }

  // --- Shared UI building blocks ---
  function segmented(items, activeKey, onChange) {
    return h("div", { class: "um-segmented" }, items.map((item) => h("button", {
      type: "button",
      class: `um-seg-btn${item.key === activeKey ? " is-active" : ""}`,
      onClick: () => {
        if (item.key === activeKey) return;
        onChange(item.key);
      },
    }, item.label)));
  }

  function filterMenu(id, label, value, activeLabel, options, onPick) {
    const isOpen = state.openMenu === id;
    const active = value !== "all";
    return h("div", { class: "um-menu-wrap" },
      h("button", {
        type: "button",
        class: `um-menu-trigger${active ? " is-active" : ""}`,
        "aria-label": `${label}: ${activeLabel}`,
        onClick: (e) => {
          e.stopPropagation();
          state.openMenu = isOpen ? null : id;
          render();
        },
      },
        h("span", { class: "um-menu-trigger-text" }, activeLabel),
        h("span", { class: "um-svg", style: { width: "12px", height: "12px", color: "var(--dim)" }, html: CHEVRON_DOWN })),
      isOpen ? h("div", { class: "um-menu-popover", onClick: (e) => e.stopPropagation() },
        options.options.map((opt) => {
          const selected = opt.value === value;
          return h("button", {
            type: "button",
            class: `um-menu-opt${selected ? " is-selected" : ""}`,
            tip: opt.tooltip || opt.label,
            onClick: () => {
              state.openMenu = null;
              onPick(opt.value);
            },
          },
            h("span", { class: "um-menu-check" }, selected ? "✓" : ""),
            h("div", { class: "um-menu-opt-body" },
              h("span", { class: "um-menu-opt-label" }, opt.label),
              opt.detail ? h("span", { class: "um-menu-opt-detail" }, opt.detail) : null),
            opt.meta ? h("span", { class: "um-menu-opt-meta" }, opt.meta) : null);
        }),
        options.truncated ? h("div", { style: { padding: "6px 8px", fontSize: "9.5px", color: "var(--dim)" } },
          state.lang === "zh" ? `按 Token 排序，显示前 ${MAX_FACET_OPTIONS} 项。` : `Showing top ${MAX_FACET_OPTIONS} by tokens.`) : null) : null);
  }

  function machineSwitcher(derived, slot) {
    const lang = state.lang;
    const s = tr(lang);
    const remotes = machineList(derived).filter((m) => m?.name);
    const key = slot === "models"
      ? "modelMachineFilter"
      : slot === "agents"
        ? "agentMachineFilter"
        : slot === "projects"
          ? "projectMachineFilter"
          : "machineFilter";
    const value = state[key] || "all";
    const items = [
      { key: "all", label: s("periodAll") },
      { key: THIS_COMPUTER, label: machineLabel(THIS_COMPUTER, lang) },
      ...remotes.map((m) => ({ key: machineFilterValue(m.name), label: m.name })),
    ];
    const onPick = (picked) => {
      state[key] = picked;
      if (slot === "models") state.leaderboardPage = 0;
      if (slot === "agents") {
        state.agentsPage = 0;
        state.agentProjectsPage = 0;
        state.agentModelsPage = 0;
        state.agentSessionsPage = 0;
      }
      if (slot === "projects") {
        state.projectsPage = 0;
        state.projectAgentsPage = 0;
        state.projectModelsPage = 0;
        state.projectSessionsPage = 0;
      }
      render();
    };
    if (items.length <= 5) return segmented(items, value, onPick);
    return filterMenu(
      `machine-${slot}`,
      s("filterMachine"),
      value,
      machineLabel(value, lang),
      { truncated: false, options: items.map((it) => ({ value: it.key, label: it.label })) },
      onPick,
    );
  }

  function sectionHeader(title, foldId, trailing) {
    const folded = state.folded.has(foldId);
    return h("div", { class: "um-section-header" },
      h("button", {
        type: "button",
        class: "um-section-toggle",
        onClick: () => {
          if (state.folded.has(foldId)) state.folded.delete(foldId);
          else state.folded.add(foldId);
          render();
        },
      },
        h("span", { class: "um-section-toggle-label" },
          h("span", { class: "um-section-chevron", html: folded ? CHEVRON_RIGHT : CHEVRON_DOWN }),
          h("span", { class: "um-section-title" }, title)),
        h("span", { class: "um-section-rule" })),
      trailing || null);
  }

  function pagerBar({ paged, onPage, compact = false, note = null, totalLabel = null }) {
    const lang = state.lang;
    const s = tr(lang);
    const { page, totalPages, totalItems, start, end } = paged;
    const rangeText = totalItems > 0
      ? s("pageRange")
        .replace("{from}", formatInt(start + 1))
        .replace("{to}", formatInt(end))
        .replace("{total}", formatInt(totalLabel ?? totalItems))
      : "—";
    const leftText = note ? `${rangeText} · ${note}` : rangeText;

    return h("div", { class: `um-pager${compact ? " um-pager-compact" : ""}` },
      h("div", { class: "um-pager-left", tip: leftText }, leftText),
      totalPages > 1 ? h("div", { class: "um-pager-nav" },
        h("button", {
          type: "button",
          class: "um-pager-btn",
          disabled: page <= 0,
          tip: s("prevPage"),
          onClick: () => onPage(page - 1),
        }, "‹"),
        h("span", { class: "um-pager-count" }, `${page + 1} / ${totalPages}`),
        h("button", {
          type: "button",
          class: "um-pager-btn",
          disabled: page >= totalPages - 1,
          tip: s("nextPage"),
          onClick: () => onPage(page + 1),
        }, "›")) : null);
  }

  function kpiBand(items, cols = 5) {
    return h("div", { class: cols === 7 ? "um-kpi-strip" : "um-kpi-strip-5" },
      items.map((item) => h("div", { class: "um-kpi-cell" },
        h("div", { class: "um-meta-label" }, item.label),
        h("div", {
          class: "um-kpi-val",
          style: item.color ? { color: item.color } : null,
          tip: item.tooltip || null,
        }, item.value),
        item.note ? h("div", { class: "um-kpi-note" }, item.note) : null)));
  }

  function shareRibbon({ items, total, colorMap, labelFor, metric, selectedKey = null, onSelect = null, turnsLabel = false }) {
    const lang = state.lang;
    const nonZero = (items || []).filter((item) => item.total > 0);
    if (!nonZero.length || total <= 0) return null;
    const hasSelection = Boolean(onSelect) || selectedKey !== null;

    const ribbon = h("div", { class: "um-ribbon-bar um-ribbon-bar-lg" },
      nonZero.map((item) => {
        const color = colorMap.get(item.key) || OTHER_CHART_COLOR;
        const label = labelFor(item);
        const share = total > 0 ? item.total / total : 0;
        const interactive = Boolean(onSelect && item.key !== "Other");
        return h("div", {
          class: `um-ribbon-seg${interactive ? " is-interactive" : ""}`,
          style: { flexGrow: String(Math.max(0.001, item.total)), background: color },
          tip: `${label} · ${formatMetricTooltip(item.total, metric, lang, { turnsLabel })} (${sharePct(share)})`,
          onClick: interactive ? () => onSelect(item.key) : null,
        });
      }));

    const legend = h("div", { class: `um-legend${hasSelection ? " um-legend-selectable" : ""}` },
      nonZero.map((item) => {
        const color = colorMap.get(item.key) || OTHER_CHART_COLOR;
        const label = labelFor(item);
        const share = total > 0 ? item.total / total : 0;
        const active = selectedKey !== null && item.key === selectedKey;
        const interactive = Boolean(onSelect && item.key !== "Other");
        const tag = interactive ? "button" : "div";
        return h(tag, {
          type: interactive ? "button" : null,
          class: `um-legend-item${hasSelection ? " um-legend-pill" : ""}${interactive ? " is-interactive" : ""}${active ? " is-active" : ""}`,
          tip: `${label} · ${formatMetricTooltip(item.total, metric, lang, { turnsLabel })} (${sharePct(share)})`,
          onClick: interactive ? () => onSelect(item.key) : null,
        },
          h("span", { class: "um-dot", style: { background: color } }),
          h("span", { class: "um-legend-label" }, label),
          h("span", { class: "um-legend-pct" }, sharePct(share)));
      }));

    return h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, ribbon, legend);
  }

  function stackedTrendCard({
    title,
    subtitle,
    series,
    colorMap,
    labelFor,
    metric,
    height = 112,
    selectedKey = null,
    onSelect = null,
    showShareRibbon = false,
    turnsLabel = false,
    emptyText = null,
  }) {
    const lang = state.lang;
    const s = tr(lang);
    const buckets = series?.weeks || [];
    const maxTotal = series?.maxTotal || 0;
    const barGap = buckets.length > 24 ? 2 : 3;
    const axisWidth = metric === "cost" ? 44 : metric === "active" ? 46 : lang === "zh" ? 42 : 32;

    const ribbonBlock = showShareRibbon && maxTotal > 0
      ? shareRibbon({
        items: series.items,
        total: series.windowTotal,
        colorMap,
        labelFor,
        metric,
        selectedKey,
        onSelect,
        turnsLabel,
      })
      : null;

    return h("div", { class: "um-card um-card-md", style: { gap: "8px" } },
      h("div", { class: "um-card-head" },
        h("div", { class: "um-card-title" }, title),
        subtitle ? h("div", { class: "um-card-sub" }, subtitle) : null),
      maxTotal === 0
        ? h("div", { class: "um-empty", style: { height: `${height + 24}px` } }, emptyText || s("noModelUsageWindow"))
        : h("div", { class: "um-chart-body" },
          h("div", { class: "um-chart-plot" },
            h("div", { class: "um-chart-yaxis", style: { width: `${axisWidth}px`, height: `${height}px` } },
              h("span", null, formatMetricAxis(maxTotal, metric, lang)),
              h("span", null, formatMetricAxis(maxTotal / 2, metric, lang)),
              h("span", null, metric === "cost" ? "$0" : "0")),
            h("div", { class: "um-chart-bars", style: { gap: `${barGap}px` } },
              buckets.map((bucket) => {
                const colTip = `${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(bucket.total, metric, lang, { turnsLabel })}`;
                const stackH = bucket.total > 0 ? Math.max(2, Math.round((bucket.total / maxTotal) * height)) : 0;
                return h("div", { class: "um-bar-col", style: { height: `${height}px` }, tip: colTip },
                  stackH > 0 ? h("div", { class: "um-bar-stack", style: { height: `${stackH}px` } },
                    bucket.segments.map((seg) => {
                      const segLabel = labelFor({ key: seg.key, name: seg.name });
                      const pct = bucket.total > 0 ? ` (${sharePct(seg.value / bucket.total)})` : "";
                      return h("div", {
                        class: "um-bar-seg",
                        style: {
                          flexGrow: String(Math.max(0.001, seg.value)),
                          background: colorMap.get(seg.key) || OTHER_CHART_COLOR,
                        },
                        tip: `${chartBucketTitle(bucket, series.granularity, lang)}\n${segLabel} · ${formatMetricWithUnit(seg.value, metric, lang, { turnsLabel })}${pct}`,
                      });
                    })) : null);
              }))),
          h("div", { class: "um-chart-xaxis" },
            h("div", { style: { width: `${axisWidth}px`, flex: "none" } }),
            h("div", { class: "um-chart-xlabels", style: { gap: `${barGap}px` } },
              buckets.map((_b, index) => h("div", { class: "um-chart-xlabel" }, chartXLabel(buckets, index, series.granularity, lang))))),
          ribbonBlock ? h("div", { class: "um-divider", style: { margin: "4px 0" } }) : null,
          ribbonBlock));
  }

  function inlineMiniTrend({ title, subtitle, series, colorMap, labelFor, metric, height = 68, turnsLabel = false, emptyText = null }) {
    const lang = state.lang;
    const s = tr(lang);
    const buckets = series?.weeks || [];
    const maxTotal = series?.maxTotal || 0;
    const barGap = buckets.length > 24 ? 2 : 3;
    const axisWidth = metric === "cost" ? 42 : metric === "active" ? 44 : lang === "zh" ? 38 : 30;

    return h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
      h("div", { class: "um-card-head" },
        h("div", { class: "um-meta-label" }, title),
        subtitle ? h("div", { style: { fontSize: "9.5px", color: "var(--dim)" } }, subtitle) : null),
      maxTotal === 0
        ? h("div", { class: "um-empty", style: { height: `${height + 16}px`, padding: 0 } }, emptyText || s("noModelUsageWindow"))
        : h("div", { class: "um-chart-body", style: { gap: "2px" } },
          h("div", { class: "um-chart-plot" },
            h("div", { class: "um-chart-yaxis", style: { width: `${axisWidth}px`, height: `${height}px`, fontSize: "8.5px" } },
              h("span", null, formatMetricAxis(maxTotal, metric, lang)),
              h("span", null, metric === "cost" ? "$0" : "0")),
            h("div", { class: "um-chart-bars", style: { gap: `${barGap}px` } },
              buckets.map((bucket) => {
                const colTip = `${chartBucketTitle(bucket, series.granularity, lang)} · ${formatMetricWithUnit(bucket.total, metric, lang, { turnsLabel })}`;
                const stackH = bucket.total > 0 ? Math.max(2, Math.round((bucket.total / maxTotal) * height)) : 0;
                return h("div", { class: "um-bar-col", style: { height: `${height}px` }, tip: colTip },
                  stackH > 0 ? h("div", { class: "um-bar-stack", style: { height: `${stackH}px` } },
                    bucket.segments.map((seg) => {
                      const segLabel = labelFor({ key: seg.key, name: seg.name });
                      const pct = bucket.total > 0 ? ` (${sharePct(seg.value / bucket.total)})` : "";
                      return h("div", {
                        class: "um-bar-seg",
                        style: {
                          flexGrow: String(Math.max(0.001, seg.value)),
                          background: colorMap.get(seg.key) || OTHER_CHART_COLOR,
                        },
                        tip: `${chartBucketTitle(bucket, series.granularity, lang)}\n${segLabel} · ${formatMetricWithUnit(seg.value, metric, lang, { turnsLabel })}${pct}`,
                      });
                    })) : null);
              }))),
          h("div", { class: "um-chart-xaxis" },
            h("div", { style: { width: `${axisWidth}px`, flex: "none" } }),
            h("div", { class: "um-chart-xlabels", style: { gap: `${barGap}px` } },
              buckets.map((_b, index) => h("div", { class: "um-chart-xlabel", style: { fontSize: "8.5px" } }, chartXLabel(buckets, index, series.granularity, lang)))))));
  }

  function inlineTokenComposition(comp) {
    const lang = state.lang;
    const s = tr(lang);
    if (!comp || comp.total <= 0) {
      return h("div", { class: "um-empty", style: { height: "64px", padding: 0 } }, s("noUsageData"));
    }
    const parts = [
      { key: "input", label: s("input"), value: comp.input, color: TOKEN_PART_COLORS.input },
      { key: "output", label: s("output"), value: comp.output, color: TOKEN_PART_COLORS.output },
      { key: "cacheWrite", label: s("cacheWriteLabel"), value: comp.cacheWrite, color: TOKEN_PART_COLORS.cacheWrite },
      { key: "cacheRead", label: s("cacheReadLabel"), value: comp.cacheRead, color: TOKEN_PART_COLORS.cacheRead },
    ];
    const activeParts = parts.filter((p) => p.value > 0);
    const hitRate = formatHitRate(comp.input, comp.cacheRead);

    return h("div", { class: "um-comp-block" },
      h("div", { class: "um-card-head" },
        h("div", { class: "um-meta-label" }, s("agentTokenCompTitle")),
        h("div", { style: { display: "flex", alignItems: "center", gap: "4px" } },
          comp.reasoning > 0 ? h("span", { class: "um-tag" }, `${lang === "zh" ? "推理" : "Reasoning"} ${formatCompact(comp.reasoning, lang)}`) : null,
          h("span", { class: "um-tag", style: { color: "var(--text)" } }, `${s("cacheHit")} ${hitRate}`))),
      h("div", { class: "um-ribbon-bar um-ribbon-bar-lg" },
        activeParts.map((part) => h("div", {
          class: "um-ribbon-seg",
          style: { flexGrow: String(Math.max(0.001, part.value)), background: part.color },
          tip: `${part.label} · ${formatTooltipNumber(part.value, lang)} (${sharePct(part.value / comp.total)})`,
        }))),
      h("div", { class: "um-comp-legend" },
        parts.map((part) => {
          const share = comp.total > 0 ? part.value / comp.total : 0;
          return h("div", {
            class: "um-comp-item",
            tip: `${part.label}: ${formatTooltipNumber(part.value, lang)} ${s("unitTokens")} (${sharePct(share)})`,
          },
            h("span", { class: "um-dot um-dot-sm", style: { background: part.color } }),
            h("span", { style: { color: "var(--muted-fg)" } }, part.label),
            h("span", { style: { color: "var(--text)", fontWeight: 500 } }, formatCompact(part.value, lang)),
            h("span", { style: { color: "var(--dim)" } }, sharePct(share)));
        })));
  }

  function breakdownBarCard({
    title,
    entries,
    metric,
    colorFor,
    iconFor,
    labelFor,
    tooltipFor,
    turnsLabel = false,
    onClickEntry = null,
    clickTip = null,
    emptyText = null,
    page = 0,
    pageSize = 5,
    rowHeight = 28,
    onPage,
  }) {
    const lang = state.lang;
    const s = tr(lang);
    const maxVal = entries?.[0]?.value || 0;
    const paged = paginate(entries || [], page, pageSize);
    const listH = pageSize * rowHeight + Math.max(0, pageSize - 1) * 2;
    const metricHead = metric === "cost"
      ? s("metricCost")
      : metric === "active"
        ? s("projColTime")
        : metric === "requests"
          ? (turnsLabel ? s("projColTurns") : s("metricRequests"))
          : s("metricTokens");

    return h("div", { class: "um-card um-card-compact", style: { justifyContent: "space-between" } },
      h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        h("div", { class: "um-card-head", style: { padding: "0 4px 2px" } },
          h("div", { class: "um-card-title" }, title),
          h("div", { style: { display: "flex", alignItems: "center", gap: "6px" } },
            h("span", { class: "um-meta-label", style: { width: "52px", textAlign: "right" } }, metricHead),
            h("span", { class: "um-meta-label", style: { width: "34px", textAlign: "right" } }, s("shareLabel")),
            onClickEntry ? h("span", { style: { width: "8px" } }) : null)),
        h("div", { class: "um-bd-list", style: { height: `${listH}px` } },
          !paged.items.length
            ? h("div", { class: "um-empty", style: { height: "100%", padding: 0 } }, emptyText || s("noUsageData"))
            : paged.items.map((entry) => {
              const name = labelFor(entry);
              const barColor = colorFor ? colorFor(entry) : "var(--accent)";
              const val = entry.value || 0;
              const pctW = maxVal > 0 ? (val / maxVal) * 100 : 0;
              const tip = [
                tooltipFor ? tooltipFor(entry) : `${name} · ${formatMetricTooltip(val, metric, lang, { turnsLabel })} (${sharePct(entry.share)})`,
                onClickEntry && clickTip ? clickTip : null,
              ].filter(Boolean).join("\n");
              const tag = onClickEntry ? "button" : "div";
              return h(tag, {
                type: onClickEntry ? "button" : null,
                class: `um-bd-row${onClickEntry ? " is-clickable" : ""}`,
                style: { height: `${rowHeight}px` },
                tip,
                onClick: onClickEntry ? () => onClickEntry(entry) : null,
              },
                h("div", { class: "um-bd-name-wrap" },
                  iconFor ? iconFor(entry) : null,
                  h("span", { class: "um-bd-name" }, name)),
                h("div", { class: "um-bd-bar" },
                  val > 0 ? h("div", { class: "um-progress-fill", style: { width: `${pctW}%`, background: barColor } }) : null),
                h("span", { class: "um-bd-val" }, formatMetricValue(val, metric, lang)),
                h("span", { class: "um-bd-share" }, sharePct(entry.share)),
                onClickEntry ? h("span", { class: "um-quick-arrow" }, "›") : null);
            }))),
      pagerBar({ paged, onPage: onPage || (() => {}), compact: true }));
  }

  // --- Navigation helpers ---
  function jumpToSection(foldId) {
    state.folded.delete(foldId);
    render();
    requestAnimationFrame(() => {
      document.getElementById(`sec-${foldId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function openModel(name) {
    if (!name) return;
    state.openMenu = null;
    state.filters = { source: "all", provider: "all", model: name };
    state.leaderboardPage = 0;
    jumpToSection("section:models");
  }

  function openAgent(id, derived) {
    if (!id) return;
    state.openMenu = null;
    state.agent = id;
    state.agentProjectsPage = 0;
    state.agentModelsPage = 0;
    state.agentSessionsPage = 0;
    if (state.agentProjectFilter !== "all") {
      state.agentProjectFilter = "all";
      state.agentsPage = 0;
    } else {
      const idx = (derived?.agents?.list || []).findIndex((a) => a.id === id);
      if (idx >= 0) state.agentsPage = Math.floor(idx / AGENTS_PAGE_SIZE);
    }
    jumpToSection("section:agents");
  }

  function openProject(key, derived) {
    if (!key) return;
    state.openMenu = null;
    state.project = key;
    state.projectAgentsPage = 0;
    state.projectModelsPage = 0;
    state.projectSessionAgent = "all";
    state.projectSessionsPage = 0;
    if (state.projectAgentFilter !== "all") {
      state.projectAgentFilter = "all";
      state.projectsPage = 0;
    } else {
      const idx = (derived?.projects?.list || []).findIndex((p) => p.key === key);
      if (idx >= 0) state.projectsPage = Math.floor(idx / PROJECTS_PAGE_SIZE);
    }
    jumpToSection("section:projects");
  }

  // --- Section 1: Limits (frozen snapshot) ---
  function renderLimitsSection() {
    if (!LIMITS || !Array.isArray(LIMITS.sections) || LIMITS.sections.length === 0) return null;
    const lang = state.lang;
    const s = tr(lang);
    const foldId = "section:subscriptions";
    const folded = state.folded.has(foldId);
    const snapshotNote = h("span", { class: "um-dim" },
      lang === "zh" ? "导出时刻快照" : "Snapshot at export");

    return h("section", { class: "um-section", id: `sec-${foldId}` },
      sectionHeader(s("sectionLiveLimits"), foldId, snapshotNote),
      folded ? null : LIMITS.sections.map((group) => h("div", { class: "um-limits-group" },
        h("div", { class: "um-limits-group-label" }, s(group.label)),
        h("div", { class: "um-limits-grid" },
          (group.cards || []).map((g, cardIdx, allCards) => {
            const statusText = localizeLimitStatus(g.status || "", lang);
            const head = h("div", { class: "um-limit-head", tip: statusText || null },
              limitIconEl(g, 13),
              h("span", { class: "um-limit-name" }, g.name || g.providerId),
              g.plan ? h("span", { class: "um-limit-plan" }, g.plan) : null,
              g.kind === "balance" && g.balance != null
                ? h("span", {
                  style: { marginLeft: "auto", fontWeight: 600, color: "var(--text)" },
                  tip: s(g.valueLabel || "accountBalance"),
                }, g.balance)
                : (statusText ? h("span", { class: `um-limit-status${g.failed ? " is-failed" : ""}` }, statusText) : null));

            if (g.kind === "spend") {
              return h("div", { class: "um-limit-card" },
                head,
                h("div", { class: `um-limit-rows${g.dim && !g.failed ? " is-dim" : ""}` },
                  h("div", { class: "um-limit-row" },
                    h("span", { class: "um-limit-row-label" }, s("periodToday")),
                    h("span", { style: { fontWeight: 500, color: g.today == null ? "var(--dim)" : "var(--text)" } }, g.today ?? "—")),
                  h("div", { class: "um-limit-row" },
                    h("span", { class: "um-limit-row-label" }, s("periodWeek")),
                    h("span", { style: { color: g.week == null ? "var(--dim)" : "var(--muted-fg)" } }, g.week ?? "—"))));
            }

            const renderRows = (rows, dim) => ((rows || []).length > 0 ? h("div", { class: `um-limit-rows${dim ? " is-dim" : ""}` },
              rows.map((r) => {
                const color = levelColor(r.level);
                const pctColor = r.percent === "—" ? "var(--dim)" : color;
                const hint = localizeTickHint(r.hint, lang);
                return h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                  h("div", { class: "um-limit-row", tip: hint || null },
                    h("span", { class: "um-limit-row-label" }, localizeWindowLabel(r.long, lang)),
                    h("div", { class: "um-limit-bar" },
                      h("div", { class: "um-limit-bar-fill", style: { width: `${Math.max(0, Math.min(100, (r.fill || 0) * 100))}%`, background: color } }),
                      r.tick != null ? h("div", { class: "um-limit-bar-tick", style: { left: `${Math.max(0, Math.min(100, r.tick * 100))}%` } }) : null),
                    h("span", { class: "um-limit-pct", style: { color: pctColor } }, r.percent),
                    h("span", { class: "um-limit-left" }, localizeTimeLeft(r.left, lang))),
                  r.detail ? h("div", { style: { fontSize: "11px", color: "var(--dim)" }, class: "um-trunc" }, localizeLimitStatus(r.detail, lang)) : null);
              })) : null);

            if (Array.isArray(g.accounts) && g.accounts.length > 1) {
              const activeAcct = g.accounts.find((a) => a.active) || null;
              const compactLabel = (acct) => {
                const full = String(acct?.label || "").trim();
                const at = full.indexOf("@");
                if (at <= 0) return full;
                const local = full.slice(0, at);
                const dup = g.accounts.some((o) => o !== acct && String(o?.label || "").split("@")[0].toLowerCase() === local.toLowerCase());
                return dup ? full : local;
              };
              const multiHead = h("div", { class: "um-limit-head", tip: statusText || null },
                limitIconEl(g, 13),
                h("span", { class: "um-limit-name" }, g.name || g.providerId),
                h("span", { class: "um-limit-acct-pill" },
                  h("span", { class: `um-limit-acct-dot${activeAcct ? " is-active" : ""}` }),
                  h("span", { class: "um-trunc" }, activeAcct ? compactLabel(activeAcct) : s("signedOutShort")),
                  h("span", { class: "um-dim" }, `· ${g.accounts.length} ▾`)),
                statusText ? h("span", { class: `um-limit-status${g.failed ? " is-failed" : ""}` }, statusText) : null);

              const orderedAccts = [...g.accounts].sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
              const opensLeft = allCards.length > 1 && cardIdx >= Math.ceil(allCards.length / 2);
              const popClass = `um-limit-hover-pop${allCards.length <= 1 ? " is-below" : (opensLeft ? " is-left" : " is-right")}`;

              return h("div", { class: "um-limit-card um-limit-card-multi" },
                multiHead,
                renderRows(g.rows, g.dim),
                h("div", { class: popClass },
                  h("div", { class: "um-limit-accounts" },
                    orderedAccts.map((a) => h("div", { class: `um-limit-acct${a.active ? " is-active" : ""}` },
                      h("div", { class: "um-limit-acct-head" },
                        limitIconEl(g, 13),
                        h("span", { class: `um-limit-acct-dot${a.active ? " is-active" : ""}` }),
                        h("span", { class: "um-limit-acct-label" }, a.label),
                        a.active ? h("span", { class: "um-limit-acct-tag" }, s("activeAccountNow")) : null),
                      a.failed
                        ? h("div", { style: { fontSize: "11px", color: "var(--destructive)" } }, `! ${localizeLimitStatus(a.status || "", lang)}`)
                        : renderRows(a.rows, a.dim))))));
            }

            return h("div", { class: "um-limit-card" },
              head,
              g.age ? h("div", { style: { fontSize: "11px", color: "var(--dim)" } }, localizeLimitStatus(g.age, lang)) : null,
              renderRows(g.rows, g.dim));
          })))));
  }

  // --- Section 2: Overview ---
  function renderOverviewSection(derived, showMachines) {
    const lang = state.lang;
    const s = tr(lang);
    const foldId = "section:stats";
    const folded = state.folded.has(foldId);
    const { config, lifetime, peak, streaks, heatmap, selectedDay, selectedTotals, selectedTop, lifetimeTop, overviewQuick } = derived;

    const requests = Number(lifetime.messages) || 0;
    const cost = Number(lifetime.cost) || 0;
    const streakText = (days) => (lang === "zh" ? `${formatInt(days)}天` : `${formatInt(days)}D`);

    const kpis = [
      {
        label: s("lifetimeTokens"),
        value: formatCompact(lifetime.total, lang),
        note: `${formatCompact(lifetime.sessions, lang)} ${s("unitSessions")} · ${s("allTime")}`,
        tooltip: `${formatTooltipNumber(lifetime.total, lang)} ${s("unitTokens")} · ${s("inShort")} ${formatTooltipNumber(lifetime.input, lang)} · ${s("outShort")} ${formatTooltipNumber(lifetime.output, lang)}${lifetime.reasoning ? ` · ${formatTooltipNumber(lifetime.reasoning, lang)} ${s("reasoningInsideOutput")}` : ""}`,
      },
      {
        label: s("totalCost"),
        value: formatCost(cost),
        note: requests > 0 ? `${formatCost(cost / requests)} ${s("perReq")}` : s("allTime"),
        tooltip: `${formatCost(cost)} · ${s("allTime")}`,
      },
      {
        label: s("requests"),
        value: formatCompact(requests, lang),
        note: s("allTime"),
        tooltip: `${formatTooltipNumber(requests, lang)} ${s("unitRequests")} · ${formatTooltipNumber(lifetime.sessions, lang)} ${s("unitSessions")}`,
      },
      {
        label: s("peakDay"),
        value: peak.day ? formatCompact(peak.tokens, lang) : "—",
        note: peak.day ? dayLabel(peak.day, { lang }) : s("noRequests"),
        tooltip: peak.day ? `${formatTooltipNumber(peak.tokens, lang)} ${s("unitTokens")} · ${dayLabel(peak.day, { lang })}` : s("noRequests"),
      },
      {
        label: s("longestTask"),
        value: formatDuration(lifetime.longestTaskMs, lang),
        note: lifetime.longestTaskMs > 0 ? s("observedSpan") : "—",
        tooltip: lifetime.longestTaskMs > 0 ? `${formatInt(lifetime.longestTaskMs)} ms` : "—",
      },
      {
        label: s("longestStreak"),
        value: streakText(streaks.longest),
        tooltip: streakText(streaks.longest),
      },
      {
        label: s("currentStreak"),
        value: streakText(streaks.current),
        color: streaks.current > 0 ? "var(--accent)" : null,
        tooltip: streakText(streaks.current),
      },
    ];

    // Heatmap card
    const palette = PALETTES.includes(config.palette) ? config.palette : "blue";
    const weekPx = 19; // 16px cell + 3px gap
    const monthsRow = h("div", { class: "um-heat-months" },
      h("div", { style: { width: "33px", flex: "none" } }),
      heatmap.months.map((m) => h("div", {
        class: "um-heat-month",
        style: { width: `${m.span * weekPx}px` },
      }, m.span >= 2 ? (m.month ? monthLabel(`${m.month}-01`, lang) : m.label) : "")));

    const weekdaysCol = h("div", { class: "um-heat-weekdays" },
      weekdayLabels(heatmap.weekStartsOn, lang).map((lbl) => h("div", { class: "um-heat-weekday" }, lbl)));

    const weeksEl = h("div", { class: "um-heat-weeks" },
      heatmap.weeks.map((week) => h("div", { class: "um-heat-week" },
        week.days.map((cell) => {
          const bg = cell.future ? "var(--muted)" : (cell.level > 0 ? heatColor(cell.level, palette) : "var(--muted)");
          const tip = cell.future ? null : heatmapTooltip(cell, heatmap.mode, lang);
          return h("div", {
            class: `um-heat-cell${cell.future ? " is-future" : " is-clickable"}${cell.date === selectedDay ? " is-selected" : ""}`,
            style: { background: bg },
            tip,
            onClick: cell.future ? null : () => {
              state.selectedDay = cell.date;
              render();
            },
          });
        }))));

    const hitTip = (totals) => `${formatTooltipNumber(totals.cacheRead, lang)} / ${formatTooltipNumber(totals.input + totals.cacheRead, lang)}`;
    const detailCol = (heading, totals, top) => h("div", { class: "um-token-detail-col" },
      h("div", { class: "um-meta-label" }, heading),
      h("div", { class: "um-stat-row" },
        h("div", { class: "um-stat-cell" },
          h("div", { class: "um-meta-label" }, s("input")),
          h("div", { class: "um-stat-cell-val", tip: `${formatTooltipNumber(totals.input, lang)} ${s("unitTokens")}` }, formatCompact(totals.input, lang))),
        h("div", { class: "um-stat-cell" },
          h("div", { class: "um-meta-label" }, s("output")),
          h("div", { class: "um-stat-cell-val", tip: `${formatTooltipNumber(totals.output, lang)} ${s("unitTokens")}` }, formatCompact(totals.output, lang))),
        h("div", { class: "um-stat-cell" },
          h("div", { class: "um-meta-label" }, s("cacheHitRate")),
          h("div", { class: "um-stat-cell-val", tip: hitTip(totals) }, formatHitRate(totals.input, totals.cacheRead))),
        h("div", { class: "um-stat-cell" },
          h("div", { class: "um-meta-label" }, s("topModel")),
          h("div", { class: "um-stat-cell-val", tip: top ? `${modelDisplayName(top.name, lang)} · ${top.sublabel}` : s("noModelUsage") }, top ? modelDisplayName(top.name, lang) : "—"))));

    const dayHeading = selectedDay === derived.today ? s("periodToday") : dayLabel(selectedDay, { weekday: true, lang });

    const heatmapCard = h("div", { class: "um-card" },
      h("div", { class: "um-card-head" },
        h("div", { class: "um-card-title" }, s("tokensHistory")),
        segmented([
          { key: "daily", label: s("heatDaily") },
          { key: "weekly", label: s("heatWeekly") },
          { key: "cumulative", label: s("heatCumulative") },
        ], state.heatmapMode, (k) => {
          state.heatmapMode = k;
          render();
        })),
      h("div", { class: "um-heat-wrap" },
        h("div", { class: "um-heat-grid" },
          monthsRow,
          h("div", { class: "um-heat-body" }, weekdaysCol, weeksEl))),
      h("div", { class: "um-heat-legend" },
        h("span", null, s("less")),
        [0, 1, 2, 3, 4].map((lv) => h("span", {
          class: "um-heat-swatch",
          style: { background: lv === 0 ? "var(--muted)" : heatColor(lv, palette) },
        })),
        h("span", null, s("more")),
        h("span", null, windowTotalLabel(heatmap.windowTotal, lang))),
      h("div", { class: "um-divider" }),
      h("div", { class: "um-token-detail" },
        detailCol(s("allTime"), lifetime, lifetimeTop),
        detailCol(dayHeading, selectedTotals, selectedTop)));

    // 3-column aligned summary band: Models | Agents | Projects
    const quick = overviewQuick;
    const topModels = quick?.topModels || [];
    const topAgents = quick?.topAgents || [];
    const topProjects = quick?.topProjects || [];
    const modelColors = modelColorMap(topModels.map((m) => m.name));
    const agentColors = agentColorMap(topAgents.map((a) => a.id));
    const projColors = projectColorMap(topProjects.map((p) => p.key));

    const summaryCard = ({ title, subtitle, targetFoldId, targetName, totalTokens, items, colorFor, leadingFor, labelFor, tooltipFor, onClickItem, emptyText }) => {
      const shown = items.reduce((sum, it) => sum + (it.tokens || 0), 0);
      const other = Math.max(0, (totalTokens || 0) - shown);
      const nonZero = items.filter((it) => it.tokens > 0);
      const jumpTip = lang === "zh" ? `跳转到「${targetName}」板块` : `Jump to ${targetName} section`;

      return h("div", { class: "um-card um-card-md", style: { gap: "8px", justifyContent: "space-between" } },
        h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          h("div", { class: "um-card-head" },
            h("div", { class: "um-card-title-group" },
              h("div", { class: "um-card-title" }, title),
              h("div", { class: "um-card-sub" }, subtitle)),
            h("button", {
              type: "button",
              class: "um-btn um-btn-sm",
              tip: jumpTip,
              onClick: () => jumpToSection(targetFoldId),
            }, s("viewAllBtn"))),
          h("div", { class: "um-ribbon-bar" },
            nonZero.map((item) => h("div", {
              class: "um-ribbon-seg is-interactive",
              style: { flexGrow: String(Math.max(0.001, item.tokens)), background: colorFor(item) },
              tip: tooltipFor(item),
              onClick: () => onClickItem(item),
            })),
            other > 0 ? h("div", {
              class: "um-ribbon-seg",
              style: { flexGrow: String(other), background: OTHER_CHART_COLOR },
              tip: `${s("otherModel")} · ${formatTooltipNumber(other, lang)} ${s("unitTokens")} (${sharePct(other / totalTokens)})`,
            }) : null),
          h("div", { class: "um-quick-list" },
            !items.length
              ? h("div", { class: "um-empty", style: { height: "148px", padding: 0 } }, emptyText)
              : items.map((item) => h("button", {
                type: "button",
                class: "um-quick-row",
                tip: tooltipFor(item),
                onClick: () => onClickItem(item),
              },
                h("span", { class: "um-quick-leading" }, leadingFor(item)),
                h("span", { class: "um-quick-name" }, labelFor(item)),
                h("span", { class: "um-quick-val" }, formatCompact(item.tokens, lang)),
                h("span", { class: "um-quick-share" }, sharePct(item.share)),
                h("span", { class: "um-quick-arrow" }, "›"))))));
    };

    const quickBand = quick ? h("div", { class: "um-overview-grid" },
      summaryCard({
        title: s("overviewTopModels"),
        subtitle: `${formatInt(quick.modelCount)} ${s("unitModels")} · ${formatCompact(quick.totalModelTokens, lang)}`,
        targetFoldId: "section:models",
        targetName: s("sectionModelUsage"),
        totalTokens: quick.totalModelTokens,
        items: topModels,
        colorFor: (m) => modelColors.get(m.name) || OTHER_CHART_COLOR,
        leadingFor: (m) => [
          h("span", { class: "um-dot", style: { background: modelColors.get(m.name) || OTHER_CHART_COLOR } }),
          logoEl(m.name, m.provider, 12),
        ],
        labelFor: (m) => modelDisplayName(m.name, lang),
        tooltipFor: (m) => `${modelDisplayName(m.name, lang)} · ${formatTooltipNumber(m.tokens, lang)} ${s("unitTokens")} (${sharePct(m.share)}) · ${formatCost(m.cost)}`,
        onClickItem: (m) => openModel(m.name),
        emptyText: s("noModelUsage"),
      }),
      summaryCard({
        title: s("overviewAgentDist"),
        subtitle: `${formatInt(quick.agentCount)} ${s("unitAgents")} · ${formatCompact(quick.totalAgentTokens, lang)}`,
        targetFoldId: "section:agents",
        targetName: s("sectionAgents"),
        totalTokens: quick.totalAgentTokens,
        items: topAgents,
        colorFor: (a) => agentColors.get(a.id) || agentColor(a.id),
        leadingFor: (a) => [
          h("span", { class: "um-dot", style: { background: agentColors.get(a.id) || agentColor(a.id) } }),
          agentIconEl(a.id, 13),
        ],
        labelFor: (a) => agentDisplayName(a.id, lang),
        tooltipFor: (a) => `${agentDisplayName(a.id, lang)} · ${formatTooltipNumber(a.tokens, lang)} ${s("unitTokens")} (${sharePct(a.share)}) · ${formatCost(a.cost)} · ${formatInt(a.requests)} ${s("unitRequests")}\n${s("projClickAgentTip")}`,
        onClickItem: (a) => openAgent(a.id, derived),
        emptyText: s("agentNone"),
      }),
      summaryCard({
        title: s("overviewTopProjects"),
        subtitle: `${formatInt(quick.projectCount)} ${s("unitProjects")} · ${formatCompact(quick.totalProjectTokens, lang)}`,
        targetFoldId: "section:projects",
        targetName: s("sectionProjects"),
        totalTokens: quick.totalProjectTokens,
        items: topProjects,
        colorFor: (p) => projColors.get(p.key) || OTHER_CHART_COLOR,
        leadingFor: (p) => h("span", { class: "um-dot", style: { background: projColors.get(p.key) || OTHER_CHART_COLOR } }),
        labelFor: (p) => projectDisplayLabel(p, lang),
        tooltipFor: (p) => `${projectDisplayLabel(p, lang)} · ${formatTooltipNumber(p.tokens, lang)} ${s("unitTokens")} (${sharePct(p.share)}) · ${formatCost(p.cost)} · ${formatInt(p.sessions)} ${s("unitSessions")}\n${s("projClickProjectTip")}`,
        onClickItem: (p) => openProject(p.key, derived),
        emptyText: s("projNone"),
      })) : null;

    return h("section", { class: "um-section", id: `sec-${foldId}` },
      sectionHeader(s("sectionTokenUsage"), foldId, showMachines ? machineSwitcher(derived, "stats") : null),
      folded ? null : h("div", { class: "um-card um-card-md" }, kpiBand(kpis, 7)),
      folded ? null : heatmapCard,
      folded ? null : quickBand);
  }

  // --- Section 3: Models ---
  function facetLabel(field, value, lang) {
    const s = tr(lang);
    if (field === "source") return agentDisplayName(value, lang);
    if (field === "provider") return value === "unknown" ? s("unknownProvider") : value;
    if (field === "model") return value === "unknown" ? s("unknownModel") : modelDisplayName(value, lang);
    return value === "unknown" ? s("unknownProject") : projectName(value);
  }

  function allLabelFor(field, lang) {
    const s = tr(lang);
    if (field === "source") return s("allAgents");
    if (field === "provider") return s("allProviders");
    if (field === "model") return s("allModels");
    return s("allProjects");
  }

  function buildFacetMenuOptions(field, facet, lang) {
    const s = tr(lang);
    const stats = (facet?.stats || []).map((st) => ({
      value: st.value,
      label: facetLabel(field, st.value, lang),
      meta: formatCompact(st.tokens, lang),
      tokens: st.tokens,
      tooltip: `${formatTooltipNumber(st.tokens, lang)} ${s("unitTokens")} · ${formatTooltipNumber(st.sessions, lang)} ${s("unitSessions")}`,
    }));
    stats.sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
    const total = facet?.total || 0;
    const truncated = Boolean(facet?.truncated) || stats.length > MAX_FACET_OPTIONS;
    return {
      truncated,
      options: [
        { value: "all", label: allLabelFor(field, lang), meta: formatCompact(total, lang), tooltip: `${formatTooltipNumber(total, lang)} ${s("unitTokens")}` },
        ...stats.slice(0, MAX_FACET_OPTIONS),
      ],
    };
  }

  function renderModelsSection(derived, showMachines) {
    const lang = state.lang;
    const s = tr(lang);
    const foldId = "section:models";
    const folded = state.folded.has(foldId);
    const { range, facets, modelSeries, leaders } = derived;
    const hasFilter = Object.values(state.filters).some((v) => v !== "all");

    const toolbar = h("div", { class: "um-toolbar" },
      segmented([
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], state.period, (key) => {
        state.period = key;
        state.leaderboardPage = 0;
        state.selectedDay = periodRange(key, { today: ANCHOR_TODAY, weekStartsOn: BASE_CONFIG.weekStartsOn }).end;
        render();
      }),
      filterMenu(
        "model-source",
        s("filterAgent"),
        state.filters.source,
        state.filters.source === "all" ? allLabelFor("source", lang) : facetLabel("source", state.filters.source, lang),
        buildFacetMenuOptions("source", facets.source, lang),
        (v) => { state.filters.source = v; state.leaderboardPage = 0; render(); },
      ),
      filterMenu(
        "model-provider",
        s("filterProvider"),
        state.filters.provider,
        state.filters.provider === "all" ? allLabelFor("provider", lang) : facetLabel("provider", state.filters.provider, lang),
        buildFacetMenuOptions("provider", facets.provider, lang),
        (v) => { state.filters.provider = v; state.leaderboardPage = 0; render(); },
      ),
      filterMenu(
        "model-name",
        s("filterModel"),
        state.filters.model,
        state.filters.model === "all" ? allLabelFor("model", lang) : facetLabel("model", state.filters.model, lang),
        buildFacetMenuOptions("model", facets.model, lang),
        (v) => { state.filters.model = v; state.leaderboardPage = 0; render(); },
      ),
      hasFilter ? h("button", {
        type: "button",
        class: "um-btn um-btn-ghost",
        onClick: () => {
          state.filters = { source: "all", provider: "all", model: "all" };
          state.leaderboardPage = 0;
          render();
        },
      }, s("clearFilters")) : null,
      h("div", { class: "um-spacer" }),
      segmented([
        { key: "tokens", label: s("metricTokens") },
        { key: "requests", label: s("metricRequests") },
        { key: "cost", label: s("metricCost") },
      ], state.modelMetric, (key) => {
        state.modelMetric = key;
        state.leaderboardPage = 0;
        render();
      }));

    // Model stacked chart
    let chartCard = null;
    if (modelSeries?.weeks?.length) {
      const metric = modelSeries.metric || state.modelMetric || "tokens";
      const weeks = modelSeries.weeks;
      const maxTotal = modelSeries.maxTotal || 0;
      const colors = modelColorMap(modelSeries.models);
      const axisWidth = metric === "cost" ? 42 : lang === "zh" ? 40 : 28;
      const fmtAxis = (v) => (metric === "cost" ? formatCostCompact(v, lang) : formatCompact(v, lang));
      const fmtAmt = (v) => (metric === "cost" ? formatCost(v) : metric === "requests" ? `${formatCompact(v, lang)} ${s("unitRequests")}` : `${formatCompact(v, lang)} ${s("unitTokens")}`);
      const scopeLabel = modelSeries.period && modelSeries.period !== "all" ? rangeLabel(modelSeries.period, lang) : weeksSpanLabel(weeks.length, lang);
      const subtitle = metric === "cost"
        ? `${scopeLabel} · ${formatCost(modelSeries.windowTotal)}`
        : metric === "requests"
          ? `${scopeLabel} · ${formatCompact(modelSeries.windowTotal, lang)} ${s("unitRequests")}`
          : `${scopeLabel} · ${formatCompact(modelSeries.windowTotal, lang)} ${s("unitTokens")} · ${modelSeries.includeCache ? s("cacheIncluded") : s("cacheExcluded")}`;

      chartCard = h("div", { class: "um-card" },
        h("div", { class: "um-card-title-group" },
          h("div", { class: "um-card-title" }, s("topModels")),
          h("div", { class: "um-card-sub" }, subtitle)),
        maxTotal === 0
          ? h("div", { class: "um-empty" }, s("noModelUsageWindow"))
          : h("div", { class: "um-chart-body", style: { gap: "8px" } },
            h("div", { class: "um-chart-plot" },
              h("div", { class: "um-chart-yaxis", style: { width: `${axisWidth}px`, height: "168px" } },
                h("span", null, fmtAxis(maxTotal)),
                h("span", null, fmtAxis(maxTotal / 2)),
                h("span", null, metric === "cost" ? "$0" : "0")),
              h("div", { class: "um-chart-bars", style: { gap: "3px" } },
                weeks.map((week) => {
                  const stackH = week.total > 0 ? Math.max(2, Math.round((week.total / maxTotal) * 168)) : 0;
                  return h("div", {
                    class: "um-bar-col",
                    style: { height: "168px" },
                    tip: `${chartBucketTitle(week, modelSeries.granularity, lang)} · ${fmtAmt(week.total)}`,
                  },
                    stackH > 0 ? h("div", { class: "um-bar-stack", style: { height: `${stackH}px`, borderRadius: 0 } },
                      week.segments.map((seg) => {
                        const amt = seg.value ?? seg.tokens ?? 0;
                        return h("div", {
                          class: "um-bar-seg",
                          style: { flexGrow: String(Math.max(0.001, amt)), background: colors.get(seg.name) || OTHER_CHART_COLOR },
                          tip: `${chartBucketTitle(week, modelSeries.granularity, lang)}\n${modelDisplayName(seg.name, lang)} · ${fmtAmt(amt)}`,
                        });
                      })) : null);
                }))),
            h("div", { class: "um-chart-xaxis" },
              h("div", { style: { width: `${axisWidth}px`, flex: "none" } }),
              h("div", { class: "um-chart-xlabels", style: { gap: "3px" } },
                weeks.map((_w, i) => h("div", { class: "um-chart-xlabel" }, chartXLabel(weeks, i, modelSeries.granularity, lang))))),
            h("div", { class: "um-legend" },
              modelSeries.models.map((name) => {
                const display = modelDisplayName(name, lang);
                return h("div", { class: "um-legend-item", tip: display },
                  h("span", { class: "um-dot um-dot-lg", style: { background: colors.get(name) || OTHER_CHART_COLOR } }),
                  h("span", { class: "um-legend-label", style: { maxWidth: "180px", fontSize: "9.5px" } }, display));
              }))));
    }

    // Paginated 2-column Model Leaderboard
    const metric = leaders.metric || state.modelMetric || "tokens";
    const allEntries = leaders.entries || [];
    const paged = paginate(allEntries, state.leaderboardPage, 10);
    const left = paged.items.slice(0, 5);
    const right = paged.items.slice(5, 10);
    const rLabel = rangeLabel(range.period, lang);
    const headerSummary = metric === "cost"
      ? `${rLabel} · ${formatCost(leaders.totalCost ?? leaders.totalValue ?? 0)} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`
      : metric === "requests"
        ? `${rLabel} · ${formatCompact(leaders.totalRequests ?? leaders.totalValue ?? 0, lang)} ${s("unitRequests")} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`
        : `${rLabel} · ${formatCompact(leaders.totalTokens, lang)} ${s("unitTokens")} · ${formatCompact(leaders.totalSessions, lang)} ${s("unitSessions")}`;

    const changeLabel = (entry) => {
      if (entry.change.kind === "none") return "";
      if (entry.change.kind === "new") return s("newBadge");
      if (entry.change.kind === "up") return `↑${entry.change.label}`;
      if (entry.change.kind === "down") return `↓${entry.change.label}`;
      return entry.change.label;
    };
    const primaryText = (e) => (metric === "cost" ? formatCost(e.cost ?? e.value ?? 0) : metric === "requests" ? `${formatCompact(e.requests ?? e.messages ?? 0, lang)} ${s("unitRequests")}` : `${formatCompact(e.tokens, lang)} ${s("unitTokens")}`);
    const primaryTip = (e) => (metric === "cost" ? formatCost(e.cost ?? e.value ?? 0) : metric === "requests" ? `${formatTooltipNumber(e.requests ?? e.messages ?? 0, lang)} ${s("unitRequests")}` : `${formatTooltipNumber(e.tokens, lang)} ${s("unitTokens")}`);
    const prevTip = (e) => (e.change.kind === "none" ? s("noPreviousPeriod") : metric === "cost" ? `${s("previousPrefix")} ${formatCost(e.previous ?? 0)}` : metric === "requests" ? `${s("previousPrefix")} ${formatTooltipNumber(e.previous ?? 0, lang)} ${s("unitRequests")}` : `${s("previousPrefix")} ${formatTooltipNumber(e.previous ?? 0, lang)} ${s("unitTokens")}`);

    const lbRow = (entry) => {
      const icon = logoEl(entry.name, entry.provider, 14);
      return h("div", { class: "um-lb-row" },
        h("div", { class: "um-lb-rank" }, `${entry.rank}.`),
        h("div", { class: "um-logo-tile" },
          icon || h("span", { style: { fontSize: "9px", fontWeight: 600 } }, initials(entry.name))),
        h("div", { class: "um-lb-info" },
          h("div", { class: "um-lb-name", tip: modelDisplayName(entry.name, lang) }, modelDisplayName(entry.name, lang)),
          h("div", { class: "um-lb-sub" }, lang === "zh" ? entry.sublabel : `by ${entry.sublabel}`)),
        h("div", { class: "um-lb-right" },
          h("div", { class: "um-lb-val", tip: primaryTip(entry) }, primaryText(entry)),
          entry.change.kind !== "none" ? h("div", {
            class: "um-lb-change",
            style: { color: changeColor(entry.change) },
            tip: prevTip(entry),
          }, changeLabel(entry)) : null));
    };

    const leaderboardCard = h("div", { class: "um-card um-card-md", style: { gap: "8px" } },
      h("div", { class: "um-card-title-group" },
        h("div", { class: "um-card-title" }, s("leaderboardTitle")),
        h("div", { class: "um-card-sub" }, headerSummary)),
      !allEntries.length
        ? h("div", { class: "um-empty", style: { height: "220px" } },
          h("div", { style: { fontWeight: 500, color: "var(--text)" } }, s("noModelUsageRange")),
          h("button", {
            type: "button",
            class: "um-btn",
            onClick: () => { state.period = "all"; state.leaderboardPage = 0; render(); },
          }, s("rangeAll")))
        : h("div", { class: "um-lb-cols" },
          h("div", { class: "um-lb-col" }, left.map(lbRow)),
          h("div", { class: "um-lb-col" }, right.map(lbRow))),
      pagerBar({
        paged,
        onPage: (p) => { state.leaderboardPage = p; render(); },
        totalLabel: leaders.totalGroups,
      }));

    return h("section", { class: "um-section", id: `sec-${foldId}` },
      sectionHeader(s("sectionModelUsage"), foldId, showMachines ? machineSwitcher(derived, "models") : null),
      folded ? null : toolbar,
      folded ? null : chartCard,
      folded ? null : leaderboardCard);
  }

  // --- Section 4: Agents ---
  function secondaryAgentLine(agent, metric, lang) {
    const s = tr(lang);
    const parts = [];
    if (metric !== "cost" && agent.cost > 0) parts.push(formatCost(agent.cost));
    if (metric === "cost") parts.push(`${formatCompact(agent.tokens, lang)} ${s("unitTokens")}`);
    if (agent.sessions > 0) parts.push(`${formatInt(agent.sessions)} ${s("unitSessions")}`);
    if (agent.projectCount > 0) parts.push(`${formatInt(agent.projectCount)} ${s("unitProjects")}`);
    const hit = formatHitRate(agent.input, agent.cacheRead);
    if (hit !== "—") parts.push(`${s("hitShort")} ${hit}`);
    return parts.join(" · ") || "—";
  }

  function renderAgentsSection(derived, showMachines) {
    const lang = state.lang;
    const s = tr(lang);
    const foldId = "section:agents";
    const folded = state.folded.has(foldId);
    const agents = derived.agents;
    const metric = agents?.metric || state.agentMetric || "tokens";

    const projOpts = agents?.projectOptions || [];
    const selectedProjOpt = projOpts.find((p) => p.key === state.agentProjectFilter);
    const activeProjLabel = state.agentProjectFilter === "all"
      ? s("allProjects")
      : projectDisplayLabel(selectedProjOpt || { key: state.agentProjectFilter, name: state.agentProjectFilter }, lang);

    const toolbar = h("div", { class: "um-toolbar" },
      segmented([
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], state.agentPeriod, (key) => {
        state.agentPeriod = key;
        state.agentsPage = 0;
        state.agentProjectsPage = 0;
        state.agentModelsPage = 0;
        state.agentSessionsPage = 0;
        render();
      }),
      filterMenu(
        "agent-proj",
        s("filterProject"),
        state.agentProjectFilter,
        activeProjLabel,
        {
          truncated: false,
          options: [
            { value: "all", label: s("allProjects"), meta: formatInt(projOpts.length) },
            ...projOpts.map((entry) => ({
              value: entry.key,
              label: projectDisplayLabel(entry, lang),
              meta: formatCompact(entry.tokens, lang),
              tooltip: `${formatTooltipNumber(entry.tokens, lang)} ${s("unitTokens")} · ${formatInt(entry.sessions)} ${s("unitSessions")}`,
            })),
          ],
        },
        (picked) => {
          state.agentProjectFilter = picked;
          state.agentsPage = 0;
          state.agentProjectsPage = 0;
          state.agentModelsPage = 0;
          state.agentSessionsPage = 0;
          render();
        },
      ),
      state.agentProjectFilter !== "all" ? h("button", {
        type: "button",
        class: "um-btn um-btn-ghost",
        onClick: () => {
          state.agentProjectFilter = "all";
          state.agentsPage = 0;
          state.agentProjectsPage = 0;
          state.agentModelsPage = 0;
          state.agentSessionsPage = 0;
          render();
        },
      }, s("clearFilters")) : null,
      h("div", { class: "um-spacer" }),
      segmented([
        { key: "tokens", label: s("metricTokens") },
        { key: "cost", label: s("metricCost") },
        { key: "requests", label: s("metricRequests") },
        { key: "active", label: s("metricActive") },
      ], state.agentMetric, (key) => {
        state.agentMetric = key;
        state.agentsPage = 0;
        state.agentProjectsPage = 0;
        state.agentModelsPage = 0;
        render();
      }));

    if (folded) {
      return h("section", { class: "um-section", id: `sec-${foldId}` },
        sectionHeader(s("sectionAgents"), foldId, showMachines ? machineSwitcher(derived, "agents") : null));
    }

    if (!agents?.list?.length) {
      return h("section", { class: "um-section", id: `sec-${foldId}` },
        sectionHeader(s("sectionAgents"), foldId, showMachines ? machineSwitcher(derived, "agents") : null),
        toolbar,
        h("div", { class: "um-card" }, h("div", { class: "um-dim" }, s("agentNone"))));
    }

    const allKeys = [...new Set([...(agents.series?.keys || []), ...agents.list.map((a) => a.id)])];
    const colorMap = agentColorMap(allKeys);
    const scopeLabel = agents.period !== "all"
      ? rangeLabel(agents.period, lang)
      : agents.series?.granularity === "week"
        ? weeksSpanLabel(agents.series.weeks.length, lang)
        : (lang === "zh" ? `近 ${agents.series?.weeks?.length || 0} 天` : `${agents.series?.weeks?.length || 0} days`);
    const trendSubtitle = [
      scopeLabel,
      formatMetricWithUnit(agents.series?.windowTotal || 0, metric, lang),
      metric === "tokens" ? (agents.includeCache ? s("cacheIncluded") : s("cacheExcluded")) : null,
    ].filter(Boolean).join(" · ");

    // Pure annotation share ribbon (read-only legend, no click-to-switch)
    const trendCard = stackedTrendCard({
      title: s("agentTrendTitle"),
      subtitle: trendSubtitle,
      series: agents.series,
      colorMap,
      labelFor: (item) => (item.key === "Other" ? s("otherModel") : agentDisplayName(item.key, lang)),
      metric,
      height: 112,
      showShareRibbon: true,
      emptyText: s("agentNone"),
    });

    // Master list
    const list = agents.list;
    const paged = paginate(list, state.agentsPage, AGENTS_PAGE_SIZE);
    const maxVal = list[0]?.value || 0;
    const listH = AGENTS_PAGE_SIZE * 66 + (AGENTS_PAGE_SIZE - 1) * 4;
    const rollupNote = agents.summary?.rollupTokens > 0
      ? s("rollupBadge").replace("{tokens}", formatCompact(agents.summary.rollupTokens, lang))
      : null;

    const masterCard = h("div", { class: "um-card um-card-md um-master-card", style: { gap: "4px" } },
      h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        h("div", { class: "um-card-head", style: { padding: "0 5px 4px" } },
          h("div", { class: "um-card-title-group" },
            h("div", { class: "um-card-title" }, s("agentDirectoryTitle")),
            h("div", { class: "um-card-sub" }, s("agentCountSummary").replace("{n}", formatInt(list.length)))),
          h("div", { class: "um-dim" }, formatMetricWithUnit(agents.summary?.totalValue || 0, metric, lang))),
        h("div", { class: "um-master-list", style: { minHeight: `${listH}px` } },
          paged.items.map((agent) => {
            const selected = agent.id === agents.selected;
            const color = colorMap.get(agent.id) || agentColor(agent.id);
            const name = agentDisplayName(agent.id, lang);
            const val = agent.value || 0;
            const pctW = maxVal > 0 ? (val / maxVal) * 100 : 0;
            const tip = [
              `${name} (${sharePct(agent.share)})`,
              `${formatTooltipNumber(agent.tokens, lang)} ${s("unitTokens")} · ${formatCost(agent.cost)}`,
              `${formatTooltipNumber(agent.requests, lang)} ${s("unitRequests")} · ${formatInt(agent.sessions)} ${s("unitSessions")} · ${formatInt(agent.projectCount)} ${s("unitProjects")}`,
              agent.busyMs > 0 ? `${s("projColTime")}: ${formatDuration(agent.busyMs, lang)}` : null,
            ].filter(Boolean).join("\n");

            return h("button", {
              type: "button",
              class: `um-select-row um-select-row-agent${selected ? " is-selected" : ""}`,
              tip,
              onClick: () => {
                if (agents.selected === agent.id) return;
                state.agent = agent.id;
                state.agentProjectsPage = 0;
                state.agentModelsPage = 0;
                state.agentSessionsPage = 0;
                render();
              },
            },
              h("span", { class: "um-select-rail", style: selected ? { background: color } : null }),
              h("div", { class: "um-select-body" },
                h("div", { class: "um-select-top" },
                  h("div", { class: "um-select-title-wrap" },
                    h("span", { class: "um-agent-tile" }, agentIconEl(agent.id, 13, { tinted: true })),
                    h("span", { class: "um-select-name" }, name)),
                  h("div", { class: "um-select-metric-wrap" },
                    h("span", { class: "um-select-metric" }, formatMetricValue(val, metric, lang)),
                    h("span", { class: "um-select-share" }, sharePct(agent.share)))),
                h("div", { class: "um-progress-track" },
                  val > 0 ? h("div", { class: "um-progress-fill", style: { width: `${pctW}%`, background: color } }) : null),
                h("div", { class: "um-select-sub" }, secondaryAgentLine(agent, metric, lang))));
          }))),
      pagerBar({ paged, onPage: (p) => { state.agentsPage = p; render(); }, note: rollupNote }));

    // Detail pane
    const detail = agents.detail;
    let detailPane = null;
    if (detail) {
      const name = agentDisplayName(detail.id, lang);
      const hitRate = formatHitRate(detail.input, detail.cacheRead);
      const machineTags = (detail.machines || []).length > 1
        ? detail.machines.map((m) => (m === null ? machineLabel(THIS_COMPUTER, lang) : m))
        : [];
      const subtitleParts = [
        detail.projectCount > 0 ? `${formatInt(detail.projectCount)} ${s("unitProjects")}` : null,
        detail.modelCount > 0 ? `${formatInt(detail.modelCount)} ${s("unitModels")}` : null,
        detail.lastMs ? `${s("projColLast")} ${since(detail.lastMs, lang)}` : null,
      ].filter(Boolean).join(" · ") || "—";
      const rollupTip = detail.rollupTokens > 0
        ? s("agentRollupNote")
          .replace("{tokens}", `${formatCompact(detail.rollupTokens, lang)} ${s("unitTokens")}`)
          .replace("{reqs}", formatCompact(detail.rollupRequests, lang))
        : null;

      const kpis = [
        {
          label: s("projColTokens"),
          value: formatCompact(detail.tokens, lang),
          note: `${formatCompact(detail.input, lang)} / ${formatCompact(detail.output, lang)}`,
          tooltip: `${formatTooltipNumber(detail.tokens, lang)} ${s("unitTokens")}\n${s("inShort")} ${formatTooltipNumber(detail.input, lang)} · ${s("outShort")} ${formatTooltipNumber(detail.output, lang)}`,
        },
        {
          label: s("projColCost"),
          value: formatCost(detail.cost),
          note: detail.requests > 0 ? `${formatCost(detail.avgCostPerReq)} ${s("perReq")}` : "—",
          tooltip: `${formatCost(detail.cost)} (${formatCost(detail.avgCostPerReq)} ${s("perReq")})`,
        },
        {
          label: s("requests"),
          value: formatCompact(detail.requests, lang),
          note: detail.sessions > 0 ? `${formatInt(detail.sessions)} ${s("unitSessions")}` : "—",
          tooltip: `${formatTooltipNumber(detail.requests, lang)} ${s("unitRequests")} · ${formatInt(detail.sessions)} ${s("unitSessions")}`,
        },
        {
          label: s("agentAvgTokensTurn"),
          value: detail.avgTokensPerReq > 0 ? formatCompact(detail.avgTokensPerReq, lang) : "—",
          note: `${s("hitShort")} ${hitRate}`,
          tooltip: detail.avgTokensPerReq > 0 ? `${formatTooltipNumber(detail.avgTokensPerReq, lang)} ${s("unitTokens")} ${s("perReq")}` : "—",
        },
        {
          label: s("projColTime"),
          value: formatDuration(detail.busyMs, lang),
          note: detail.firstMs ? `${s("projFirst")} ${since(detail.firstMs, lang)}` : "—",
          tooltip: `${s("projTimeTip")}${detail.firstMs ? `\n${s("projFirst")}: ${stamp(detail.firstMs, lang)}` : ""}${detail.lastMs ? `\n${s("projColLast")}: ${stamp(detail.lastMs, lang)}` : ""}`,
        },
      ];

      const modelColors = modelColorMap(detail.trend?.keys || detail.models.map((m) => m.name));
      const projColors = projectColorMap(detail.projects.map((p) => p.key));
      const mode = state.agentDetailView === "activity" ? "activity" : "overview";

      let subBody;
      if (mode === "activity") {
        const allSessions = detail.sessionList || [];
        const sesPaged = paginate(allSessions, state.agentSessionsPage, 5);
        const hasMultiMachines = new Set(allSessions.map((ses) => ses.machine ?? null)).size > 1;
        subBody = h("div", { class: "um-detail-body" },
          inlineMiniTrend({
            title: s("agentActivityByModel"),
            subtitle: formatMetricWithUnit(detail.trend?.windowTotal || 0, metric, lang),
            series: detail.trend,
            colorMap: modelColors,
            labelFor: (item) => modelDisplayName(item.name, lang),
            metric,
            height: 76,
            emptyText: s("agentNone"),
          }),
          h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
            h("div", { class: "um-session-header" },
              h("span", { class: "um-meta-label um-col-proj" }, s("projColProject")),
              h("span", { class: "um-meta-label", style: { flex: 1 } }, s("projColModel")),
              h("span", { class: "um-meta-label um-num-46", tip: s("projTurnsTip") }, s("projColTurns")),
              h("span", { class: "um-meta-label um-num-58" }, s("projColTokens")),
              h("span", { class: "um-meta-label um-num-54" }, s("projColCost")),
              h("span", { class: "um-meta-label um-num-54", tip: s("projTimeTip") }, s("projColTime")),
              h("span", { class: "um-meta-label um-num-66" }, s("projColLast"))),
            h("div", { style: { minHeight: "150px" } },
              !sesPaged.items.length
                ? h("div", { class: "um-empty", style: { height: "150px", padding: 0 } }, s("agentNoProjectSessions"))
                : sesPaged.items.map((session) => {
                  const projLabel = session.projectKey
                    ? projectDisplayLabel({ key: session.projectKey, name: session.projectName }, lang)
                    : s("unknownProject");
                  const model = modelDisplayName(session.model, lang);
                  const machineTag = hasMultiMachines && session.machine ? session.machine : null;
                  const tip = [
                    `${projLabel} · ${model}`,
                    session.machine ? `${s("filterMachine")}: ${session.machine}` : null,
                    `${s("projColStarted")}: ${stamp(session.firstMs, lang)}`,
                    `${s("projColLast")}: ${stamp(session.lastMs, lang)}`,
                    session.id,
                  ].filter(Boolean).join("\n");

                  return h("div", { class: "um-session-row", tip },
                    session.projectKey
                      ? h("button", {
                        type: "button",
                        class: "um-col-proj um-link-btn",
                        tip: s("projClickProjectTip"),
                        onClick: () => openProject(session.projectKey, derived),
                      }, h("span", { class: "um-trunc" }, projLabel))
                      : h("span", { class: "um-col-proj", style: { color: "var(--dim)" } }, projLabel),
                    h("div", { class: "um-col-model" },
                      logoEl(session.model, null, 12),
                      h("span", { class: "um-trunc" }, model),
                      session.otherModels > 0 ? h("span", { class: "um-tag" }, `+${session.otherModels}`) : null,
                      machineTag ? h("span", { class: "um-tag" }, machineTag) : null),
                    h("span", { class: "um-num-46 um-strong" }, formatInt(session.requests)),
                    h("span", { class: "um-num-58", tip: formatTooltipNumber(session.tokens, lang) }, formatCompact(session.tokens, lang)),
                    h("span", { class: "um-num-54" }, formatCost(session.cost)),
                    h("span", { class: "um-num-54" }, formatDuration(session.busyMs, lang)),
                    h("span", { class: "um-num-66", tip: stamp(session.lastMs, lang) }, since(session.lastMs, lang)));
                })),
            pagerBar({
              paged: sesPaged,
              onPage: (p) => { state.agentSessionsPage = p; render(); },
              totalLabel: detail.sessionCount,
            })));
      } else {
        subBody = h("div", { class: "um-detail-body" },
          inlineTokenComposition(detail.composition),
          h("div", { class: "um-breakdown-grid" },
            breakdownBarCard({
              title: s("agentProjectsTitle"),
              entries: detail.projects,
              metric,
              colorFor: (e) => projColors.get(e.key) || "var(--accent)",
              iconFor: (e) => h("span", { class: "um-dot", style: { background: projColors.get(e.key) || "var(--accent)" } }),
              labelFor: (e) => projectDisplayLabel(e, lang),
              tooltipFor: (e) => `${projectDisplayLabel(e, lang)} · ${formatMetricTooltip(e.value, metric, lang)} (${sharePct(e.share)})\n${formatInt(e.sessions)} ${s("unitSessions")} · ${formatCost(e.cost)} · ${formatDuration(e.busyMs, lang)}`,
              onClickEntry: (e) => openProject(e.key, derived),
              clickTip: s("projClickProjectTip"),
              emptyText: s("agentNoProjectSessions"),
              page: state.agentProjectsPage,
              pageSize: 5,
              rowHeight: 28,
              onPage: (p) => { state.agentProjectsPage = p; render(); },
            }),
            breakdownBarCard({
              title: s("agentModelsTitle"),
              entries: detail.models,
              metric,
              colorFor: (e) => modelColors.get(e.name) || OTHER_CHART_COLOR,
              iconFor: (e) => logoEl(e.name, null, 12),
              labelFor: (e) => modelDisplayName(e.name, lang),
              tooltipFor: (e) => `${modelDisplayName(e.name, lang)} · ${formatMetricTooltip(e.value, metric, lang)} (${sharePct(e.share)})\n${formatInt(e.requests)} ${s("unitRequests")} · ${formatCost(e.cost)}`,
              page: state.agentModelsPage,
              pageSize: 5,
              rowHeight: 28,
              onPage: (p) => { state.agentModelsPage = p; render(); },
            })));
      }

      detailPane = h("div", { class: "um-detail" },
        h("div", { class: "um-card um-card-md" },
          h("div", { class: "um-detail-head" },
            h("div", { class: "um-detail-title-row" },
              h("span", { class: "um-agent-tile um-agent-tile-lg" }, agentIconEl(detail.id, 17, { tinted: true })),
              h("div", { class: "um-card-title-group" },
                h("div", { class: "um-detail-title" }, name),
                h("div", { class: "um-detail-sub" }, subtitleParts))),
            h("div", { class: "um-detail-tags" },
              rollupTip ? h("span", { class: "um-tag", tip: rollupTip }, s("rollupBadge").replace("{tokens}", formatCompact(detail.rollupTokens, lang))) : null,
              machineTags.map((t) => h("span", { class: "um-tag" }, t)))),
          kpiBand(kpis, 5)),
        h("div", { class: "um-card um-card-md um-detail-card", style: { gap: "8px" } },
          h("div", { class: "um-card-head" },
            segmented([
              { key: "overview", label: s("agentSubOverview") },
              { key: "activity", label: `${s("agentSubActivity")} (${formatInt(detail.sessionCount)})` },
            ], mode, (k) => { state.agentDetailView = k; render(); })),
          subBody));
    }

    return h("section", { class: "um-section", id: `sec-${foldId}` },
      sectionHeader(s("sectionAgents"), foldId, showMachines ? machineSwitcher(derived, "agents") : null),
      toolbar,
      trendCard,
      h("div", { class: "um-workspace" },
        h("div", { class: "um-master" }, masterCard),
        detailPane));
  }

  // --- Section 5: Projects ---
  function secondaryProjectValue(entry, metric, lang) {
    const s = tr(lang);
    if (metric === "tokens") return entry.cost > 0 ? formatCost(entry.cost) : `${formatCompact(entry.requests, lang)} ${s("unitTurns")}`;
    return `${formatCompact(entry.tokens, lang)} ${s("unitTokens")}`;
  }

  function renderProjectsSection(derived, showMachines) {
    const lang = state.lang;
    const s = tr(lang);
    const foldId = "section:projects";
    const folded = state.folded.has(foldId);
    const projects = derived.projects;
    const metric = projects?.metric || state.projectMetric || "tokens";

    const agentOpts = projects?.agentOptions || [];
    const activeAgentLabel = state.projectAgentFilter === "all"
      ? s("allAgents")
      : agentDisplayName(state.projectAgentFilter, lang);

    const toolbar = h("div", { class: "um-toolbar" },
      segmented([
        { key: "all", label: s("periodAll") },
        { key: "month", label: s("periodMonth") },
        { key: "week", label: s("periodWeek") },
        { key: "day", label: s("periodToday") },
      ], state.projectPeriod, (key) => {
        state.projectPeriod = key;
        state.projectsPage = 0;
        state.projectAgentsPage = 0;
        state.projectModelsPage = 0;
        state.projectSessionsPage = 0;
        render();
      }),
      filterMenu(
        "proj-agent",
        s("filterAgent"),
        state.projectAgentFilter,
        activeAgentLabel,
        {
          truncated: false,
          options: [
            { value: "all", label: s("allAgents"), meta: formatInt(agentOpts.length) },
            ...agentOpts.map((entry) => ({
              value: entry.id,
              label: agentDisplayName(entry.id, lang),
              meta: formatCompact(entry.tokens, lang),
              tooltip: `${formatTooltipNumber(entry.tokens, lang)} ${s("unitTokens")} · ${formatInt(entry.sessions)} ${s("unitSessions")}`,
            })),
          ],
        },
        (picked) => {
          state.projectAgentFilter = picked;
          state.projectsPage = 0;
          state.projectAgentsPage = 0;
          state.projectModelsPage = 0;
          state.projectSessionsPage = 0;
          render();
        },
      ),
      state.projectAgentFilter !== "all" ? h("button", {
        type: "button",
        class: "um-btn um-btn-ghost",
        onClick: () => {
          state.projectAgentFilter = "all";
          state.projectsPage = 0;
          state.projectAgentsPage = 0;
          state.projectModelsPage = 0;
          state.projectSessionsPage = 0;
          render();
        },
      }, s("clearFilters")) : null,
      h("div", { class: "um-spacer" }),
      segmented([
        { key: "tokens", label: s("metricTokens") },
        { key: "cost", label: s("metricCost") },
        { key: "requests", label: s("metricTurns") },
        { key: "active", label: s("metricActive") },
      ], state.projectMetric, (key) => {
        state.projectMetric = key;
        state.projectsPage = 0;
        state.projectAgentsPage = 0;
        state.projectModelsPage = 0;
        render();
      }));

    if (folded) {
      return h("section", { class: "um-section", id: `sec-${foldId}` },
        sectionHeader(s("sectionProjects"), foldId, showMachines ? machineSwitcher(derived, "projects") : null));
    }

    if (!projects?.list?.length) {
      return h("section", { class: "um-section", id: `sec-${foldId}` },
        sectionHeader(s("sectionProjects"), foldId, showMachines ? machineSwitcher(derived, "projects") : null),
        toolbar,
        h("div", { class: "um-card" }, h("div", { class: "um-dim" }, s("projNone"))));
    }

    const seriesKeys = projects.series?.keys || projects.list.slice(0, 6).map((p) => p.key);
    const colorMap = projectColorMap(seriesKeys);
    const byKey = new Map(projects.list.map((p) => [p.key, p]));

    const selectProject = (key) => {
      if (projects.selected === key) return;
      state.project = key;
      state.projectAgentsPage = 0;
      state.projectModelsPage = 0;
      state.projectSessionAgent = "all";
      state.projectSessionsPage = 0;
      const idx = projects.list.findIndex((p) => p.key === key);
      if (idx >= 0) state.projectsPage = Math.floor(idx / PROJECTS_PAGE_SIZE);
      render();
    };

    const scopeLabel = projects.period !== "all"
      ? rangeLabel(projects.period, lang)
      : projects.series?.granularity === "week"
        ? weeksSpanLabel(projects.series.weeks.length, lang)
        : (lang === "zh" ? `近 ${projects.series?.weeks?.length || 0} 天` : `${projects.series?.weeks?.length || 0} days`);
    const trendSubtitle = [
      scopeLabel,
      formatMetricWithUnit(projects.series?.windowTotal || 0, metric, lang, { turnsLabel: true }),
      metric === "tokens" ? (projects.includeCache ? s("cacheIncluded") : s("cacheExcluded")) : null,
    ].filter(Boolean).join(" · ");

    const trendCard = stackedTrendCard({
      title: s("projTrendTitle"),
      subtitle: trendSubtitle,
      series: projects.series,
      colorMap,
      labelFor: (item) => (item.key === "Other"
        ? s("otherModel")
        : projectDisplayLabel(byKey.get(item.key) || { key: item.key, name: item.name }, lang)),
      metric,
      height: 112,
      selectedKey: projects.selected,
      onSelect: selectProject,
      showShareRibbon: true,
      turnsLabel: true,
      emptyText: s("projNone"),
    });

    // Master list
    const list = projects.list;
    const paged = paginate(list, state.projectsPage, PROJECTS_PAGE_SIZE);
    const maxVal = list[0]?.value || 0;
    const listH = PROJECTS_PAGE_SIZE * 64 + (PROJECTS_PAGE_SIZE - 1) * 4;
    const unknownNote = projects.summary?.unknownRequests > 0
      ? s("projUnknown").replace("{n}", formatInt(projects.summary.unknownRequests))
      : null;

    const masterCard = h("div", { class: "um-card um-card-md um-master-card", style: { gap: "4px" } },
      h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        h("div", { class: "um-card-head", style: { padding: "0 5px 4px" } },
          h("div", { class: "um-card-title-group" },
            h("div", { class: "um-card-title" }, s("projDirectoryTitle")),
            h("div", { class: "um-card-sub" }, s("projAttributedNote").replace("{n}", formatInt(projects.count)))),
          h("div", { class: "um-dim" }, formatMetricWithUnit(projects.summary?.attributedTotal || 0, metric, lang, { turnsLabel: true }))),
        h("div", { class: "um-master-list", style: { minHeight: `${listH}px` } },
          paged.items.map((project) => {
            const selected = project.key === projects.selected;
            const color = colorMap.get(project.key) || "var(--dim)";
            const label = projectDisplayLabel(project, lang);
            const val = project.value || 0;
            const pctW = maxVal > 0 ? (val / maxVal) * 100 : 0;
            const shownAgents = (project.agents || []).slice(0, 4);
            const extraAgents = Math.max(0, (project.agents || []).length - shownAgents.length);
            const tip = [
              project.paths?.length ? project.paths.join("\n") : null,
              `${formatTooltipNumber(project.tokens, lang)} ${s("unitTokens")} · ${formatCost(project.cost)} · ${formatInt(project.requests)} ${s("unitTurns")} · ${formatInt(project.sessions)} ${s("unitSessions")}`,
            ].filter(Boolean).join("\n");

            return h("button", {
              type: "button",
              class: `um-select-row um-select-row-project${selected ? " is-selected" : ""}`,
              tip,
              onClick: () => selectProject(project.key),
            },
              h("span", { class: "um-select-rail", style: selected ? { background: color } : null }),
              h("div", { class: "um-select-body" },
                h("div", { class: "um-select-top" },
                  h("div", { class: "um-select-title-wrap um-select-title-wrap-sm" },
                    h("span", { class: "um-dot", style: { background: color } }),
                    h("span", { class: "um-select-name um-select-name-proj" }, label)),
                  h("span", { class: "um-select-metric um-select-metric-proj" }, formatMetricValue(val, metric, lang))),
                h("div", { class: "um-progress-track um-progress-track-sm" },
                  val > 0 ? h("div", { class: "um-progress-fill", style: { width: `${pctW}%`, background: color } }) : null),
                h("div", { class: "um-select-sub-row" },
                  h("div", { class: "um-select-agents" },
                    shownAgents.map((id) => agentIconEl(id, 11)),
                    extraAgents > 0 ? h("span", { style: { fontSize: "9px", color: "var(--dim)" } }, `+${extraAgents}`) : null,
                    h("span", { class: "um-select-sub" }, `${formatInt(project.sessions)} ${s("unitSessions")} · ${since(project.lastMs, lang)}`)),
                  h("span", { class: "um-select-sub", style: { flex: "none" } }, `${secondaryProjectValue(project, metric, lang)} · ${sharePct(project.share)}`))))
          }))),
      pagerBar({
        paged,
        onPage: (p) => { state.projectsPage = p; render(); },
        note: unknownNote,
        totalLabel: projects.count,
      }));

    // Detail pane
    const project = byKey.get(projects.selected);
    const detail = projects.detail;
    let detailPane = null;
    if (detail) {
      const title = projectDisplayLabel(project || { key: detail.key, name: detail.key }, lang);
      const hitRate = formatHitRate(detail.input, detail.cacheRead);
      const avgCost = detail.requests > 0 ? detail.cost / detail.requests : 0;
      const machineTags = (detail.machines || []).length > 1
        ? detail.machines.map((m) => (m === null ? machineLabel(THIS_COMPUTER, lang) : m))
        : [];
      const pathSubtitle = detail.paths.length > 1 ? `${detail.paths[0]}  (+${detail.paths.length - 1})` : (detail.paths[0] || "—");
      const subpathTip = (detail.subpaths?.length || 0) > 1
        ? [
          s("projSubpathsTitle"),
          ...detail.subpaths.map((sp) => `${sp.name === "__root__" ? s("projRootPath") : sp.name} · ${formatMetricTooltip(sp.value, metric, lang, { turnsLabel: true })} (${sharePct(sp.share)})`),
          "",
          ...detail.paths,
        ].join("\n")
        : detail.paths.join("\n");

      const kpis = [
        {
          label: s("projColTokens"),
          value: formatCompact(detail.tokens, lang),
          note: `${formatCompact(detail.input, lang)} / ${formatCompact(detail.output, lang)}`,
          tooltip: `${formatTooltipNumber(detail.tokens, lang)} ${s("unitTokens")}\n${s("inShort")} ${formatTooltipNumber(detail.input, lang)} · ${s("outShort")} ${formatTooltipNumber(detail.output, lang)} · ${s("cacheReadLabel")} ${formatTooltipNumber(detail.cacheRead, lang)}`,
        },
        {
          label: s("projColCost"),
          value: formatCost(detail.cost),
          note: detail.requests > 0 ? `${formatCost(avgCost)} ${s("perReq")}` : "—",
          tooltip: `${formatCost(detail.cost)} (${formatCost(avgCost)} ${s("perReq")})`,
        },
        {
          label: s("projColTurns"),
          value: formatCompact(detail.requests, lang),
          note: `${formatInt(detail.sessions)} ${s("unitSessions")}`,
          tooltip: `${formatTooltipNumber(detail.requests, lang)} ${s("unitTurns")} · ${formatInt(detail.sessions)} ${s("unitSessions")}\n${s("projTurnsTip")}`,
        },
        {
          label: s("projColTime"),
          value: formatDuration(detail.busyMs, lang),
          note: since(detail.lastMs, lang),
          tooltip: `${s("projTimeTip")}\n${s("projFirst")}: ${stamp(detail.firstMs, lang)}\n${s("projColLast")}: ${stamp(detail.lastMs, lang)}`,
        },
        {
          label: s("cacheHit"),
          value: hitRate,
          note: detail.cacheRead > 0 ? `${s("hitShort")} ${formatCompact(detail.cacheRead, lang)}` : "—",
          tooltip: `${formatTooltipNumber(detail.cacheRead, lang)} / ${formatTooltipNumber(detail.input + detail.cacheRead, lang)}`,
        },
      ];

      const agentColors = agentColorMap(detail.trend?.keys || detail.agents.map((a) => a.name));
      const modelColors = modelColorMap(detail.models.map((m) => m.name));
      const mode = state.projectDetailView === "sessions" ? "sessions" : "overview";
      const sessionAgents = [...new Set((detail.sessionList || []).map((ses) => ses.agent).filter(Boolean))];
      const activeSesAgent = state.projectSessionAgent && sessionAgents.includes(state.projectSessionAgent) ? state.projectSessionAgent : "all";

      let subBody;
      if (mode === "sessions") {
        const allSessions = detail.sessionList || [];
        const filtered = activeSesAgent === "all" ? allSessions : allSessions.filter((ses) => ses.agent === activeSesAgent);
        const sesPaged = paginate(filtered, state.projectSessionsPage, 8);
        const hasMultiMachines = new Set(allSessions.map((ses) => ses.machine ?? null)).size > 1;

        subBody = h("div", { class: "um-detail-body" },
          h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
            h("div", { class: "um-session-header" },
              h("span", { class: "um-meta-label um-col-agent" }, s("projColAgent")),
              h("span", { class: "um-meta-label", style: { flex: 1 } }, s("projColModel")),
              h("span", { class: "um-meta-label um-num-46", tip: s("projTurnsTip") }, s("projColTurns")),
              h("span", { class: "um-meta-label um-num-58" }, s("projColTokens")),
              h("span", { class: "um-meta-label um-num-54" }, s("projColCost")),
              h("span", { class: "um-meta-label um-num-54", tip: s("projTimeTip") }, s("projColTime")),
              h("span", { class: "um-meta-label um-num-66" }, s("projColLast"))),
            h("div", { style: { minHeight: "240px" } },
              !sesPaged.items.length
                ? h("div", { class: "um-empty", style: { height: "240px", padding: 0 } }, s("noUsageData"))
                : sesPaged.items.map((session) => {
                  const model = modelDisplayName(session.model, lang);
                  const machineTag = hasMultiMachines && session.machine ? session.machine : null;
                  const tip = [
                    `${agentDisplayName(session.agent, lang)} · ${model}`,
                    session.subpath ? `/${session.subpath}` : null,
                    session.machine ? `${s("filterMachine")}: ${session.machine}` : null,
                    `${s("projColStarted")}: ${stamp(session.firstMs, lang)}`,
                    `${s("projColLast")}: ${stamp(session.lastMs, lang)}`,
                    session.id,
                  ].filter(Boolean).join("\n");

                  return h("div", { class: "um-session-row", tip },
                    h("button", {
                      type: "button",
                      class: "um-col-agent um-link-btn",
                      tip: s("projClickAgentTip"),
                      onClick: () => openAgent(session.agent, derived),
                    },
                      agentIconEl(session.agent, 12),
                      h("span", { class: "um-trunc" }, agentDisplayName(session.agent, lang))),
                    h("div", { class: "um-col-model" },
                      logoEl(session.model, null, 12),
                      h("span", { class: "um-trunc" }, model),
                      session.otherModels > 0 ? h("span", { class: "um-tag" }, `+${session.otherModels}`) : null,
                      machineTag ? h("span", { class: "um-tag" }, machineTag) : null),
                    h("span", { class: "um-num-46 um-strong" }, formatInt(session.requests)),
                    h("span", { class: "um-num-58", tip: formatTooltipNumber(session.tokens, lang) }, formatCompact(session.tokens, lang)),
                    h("span", { class: "um-num-54" }, formatCost(session.cost)),
                    h("span", { class: "um-num-54" }, formatDuration(session.busyMs, lang)),
                    h("span", { class: "um-num-66", tip: stamp(session.lastMs, lang) }, since(session.lastMs, lang)));
                }))),
          pagerBar({
            paged: sesPaged,
            onPage: (p) => { state.projectSessionsPage = p; render(); },
            totalLabel: activeSesAgent === "all" ? detail.sessionCount : filtered.length,
          }));
      } else {
        subBody = h("div", { class: "um-detail-body" },
          inlineMiniTrend({
            title: s("projActivityByAgent"),
            subtitle: formatMetricWithUnit(detail.trend?.windowTotal || 0, metric, lang, { turnsLabel: true }),
            series: detail.trend,
            colorMap: agentColors,
            labelFor: (item) => agentDisplayName(item.key, lang),
            metric,
            height: 68,
            turnsLabel: true,
            emptyText: s("projNone"),
          }),
          h("div", { class: "um-breakdown-grid" },
            breakdownBarCard({
              title: s("projAgents"),
              entries: detail.agents,
              metric,
              colorFor: (e) => agentColor(e.name),
              iconFor: (e) => agentIconEl(e.name, 13),
              labelFor: (e) => agentDisplayName(e.name, lang),
              tooltipFor: (e) => `${agentDisplayName(e.name, lang)} · ${formatMetricTooltip(e.value, metric, lang, { turnsLabel: true })} (${sharePct(e.share)})\n${formatInt(e.sessions)} ${s("unitSessions")} · ${formatCost(e.cost)} · ${formatDuration(e.busyMs, lang)}`,
              turnsLabel: true,
              onClickEntry: (e) => openAgent(e.name, derived),
              clickTip: s("projClickAgentTip"),
              page: state.projectAgentsPage,
              pageSize: 4,
              rowHeight: 26,
              onPage: (p) => { state.projectAgentsPage = p; render(); },
            }),
            breakdownBarCard({
              title: s("projModels"),
              entries: detail.models,
              metric,
              colorFor: (e) => modelColors.get(e.name) || OTHER_CHART_COLOR,
              iconFor: (e) => logoEl(e.name, null, 12),
              labelFor: (e) => modelDisplayName(e.name, lang),
              tooltipFor: (e) => `${modelDisplayName(e.name, lang)} · ${formatMetricTooltip(e.value, metric, lang, { turnsLabel: true })} (${sharePct(e.share)})\n${formatInt(e.sessions)} ${s("unitSessions")} · ${formatCost(e.cost)} · ${formatDuration(e.busyMs, lang)}`,
              turnsLabel: true,
              page: state.projectModelsPage,
              pageSize: 4,
              rowHeight: 26,
              onPage: (p) => { state.projectModelsPage = p; render(); },
            })));
      }

      detailPane = h("div", { class: "um-detail" },
        h("div", { class: "um-card um-card-md" },
          h("div", { class: "um-detail-head", style: { alignItems: "flex-start" } },
            h("div", { class: "um-card-title-group" },
              h("div", { class: "um-detail-title" }, title),
              h("div", { class: "um-detail-sub", tip: subpathTip }, pathSubtitle)),
            h("div", { class: "um-detail-tags" },
              (detail.subpaths?.length || 0) > 1 ? h("span", { class: "um-tag", tip: subpathTip }, s("subpathsBadge").replace("{n}", formatInt(detail.paths.length))) : null,
              machineTags.map((t) => h("span", { class: "um-tag" }, t)))),
          kpiBand(kpis, 5)),
        h("div", { class: "um-card um-card-md um-detail-card", style: { gap: "8px" } },
          h("div", { class: "um-card-head" },
            segmented([
              { key: "overview", label: s("projSubOverview") },
              { key: "sessions", label: `${s("projSubSessions")} (${formatInt(detail.sessionCount)})` },
            ], mode, (k) => { state.projectDetailView = k; render(); }),
            mode === "sessions" && sessionAgents.length > 1 ? h("div", { class: "um-pill-bar" },
              h("button", {
                type: "button",
                class: `um-pill${activeSesAgent === "all" ? " is-active" : ""}`,
                onClick: () => { state.projectSessionAgent = "all"; state.projectSessionsPage = 0; render(); },
              }, s("periodAll")),
              sessionAgents.map((id) => h("button", {
                type: "button",
                class: `um-pill${activeSesAgent === id ? " is-active" : ""}`,
                onClick: () => { state.projectSessionAgent = id; state.projectSessionsPage = 0; render(); },
              }, agentDisplayName(id, lang)))) : null),
          subBody));
    }

    return h("section", { class: "um-section", id: `sec-${foldId}` },
      sectionHeader(s("sectionProjects"), foldId, showMachines ? machineSwitcher(derived, "projects") : null),
      toolbar,
      trendCard,
      h("div", { class: "um-workspace" },
        h("div", { class: "um-master um-master-projects" }, masterCard),
        detailPane));
  }

  // --- Root render ---
  function render() {
    applyTheme();
    const lang = state.lang;
    const s = tr(lang);
    const derived = computeDashboard();
    const showMachines = hasMachineSwitcher(derived);
    const exportedLabel = formatTimestamp(DATA.exportedAt, { lang }) || DATA.exportedAt || "";
    const statusText = lang === "zh" ? `导出于 ${exportedLabel}` : `Exported ${exportedLabel}`;

    const headerBar = h("header", { class: "um-header-bar" },
      h("div", { class: "um-container" },
        h("div", { class: "um-header-row" },
          h("div", { class: "um-title-wrap" },
            h("h1", { class: "um-page-title" }, s("appTitle")),
            h("span", {
              class: "um-static-badge",
              tip: `${statusText}\n${formatInt(SNAPSHOT.rows?.length || 0)} ${lang === "zh" ? "条聚合记录" : "rows"}`,
            }, lang === "zh" ? "静态快照" : "Static Snapshot")),
          h("div", { class: "um-header-actions" },
            h("span", { class: "um-status-text" }, statusText),
            h("button", {
              type: "button",
              class: "um-btn",
              onClick: () => { state.includeCache = !state.includeCache; render(); },
            }, state.includeCache ? s("cacheIncluded") : s("cacheExcluded")),
            h("button", {
              type: "button",
              class: "um-btn",
              onClick: () => { state.lang = state.lang === "zh" ? "en" : "zh"; render(); },
            }, state.lang === "zh" ? "EN" : "中文"),
            h("button", {
              type: "button",
              class: "um-btn",
              onClick: () => { state.dark = !state.dark; render(); },
            }, state.dark ? (lang === "zh" ? "浅色" : "Light") : (lang === "zh" ? "深色" : "Dark"))))));

    const main = h("main", { class: "um-main" },
      h("div", { class: "um-container" },
        h("div", { class: "um-sections" },
          renderLimitsSection(),
          renderOverviewSection(derived, showMachines),
          renderModelsSection(derived, showMachines),
          renderAgentsSection(derived, showMachines),
          renderProjectsSection(derived, showMachines))));

    const root = document.getElementById("um-root");
    root.replaceChildren(h("div", { class: "um-shell" }, headerBar, main));
  }

  render();
})();
