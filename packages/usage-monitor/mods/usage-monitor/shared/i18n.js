// Lightweight localization dictionary (English & Simplified Chinese)
// shared by the bottom bar popover, Stats dashboard, and unified Settings.
import { formatCompact, formatInt } from "../stats/analytics.js";

export const LANGUAGES = [
  { key: "en", label: "English" },
  { key: "zh", label: "中文" },
];

const DICT = {
  en: {
    // Navigation & headers
    appTitle: "Usage Monitor",
    settings: "Settings",
    backBtn: "← Back",
    backDashboard: "← Stats",
    settingsSubtitle: "Manage bottom bar Limits, Stats dashboard, providers, and WebDAV sync.",
    refresh: "↻ Refresh",
    refreshNow: "Refresh now",
    refreshing: "Refreshing…",
    exportBtn: "Export",
    exporting: "Exporting…",
    saving: "Saving…",
    preparing: "Preparing…",
    updatedPrefix: "Updated",
    showingLastSnapshot: "Showing last snapshot",
    unavailable: "Unavailable",
    couldNotPrepare: "Could not prepare dashboard",
    openFullStats: "Open Usage Monitor",
    openSettingsTab: "Open settings",
    openSettingsBtn: "Open Settings",

    // Popover switcher & limits panel
    modeLimits: "Limits",
    modeStats: "Stats",
    thisSession: "This session",
    thisSessionInline: "this session",
    tokensToday7d: "Tokens today / 7d",
    accountBalance: "Account balance",
    chooseCodexSession: "Choose Codex session…",
    cancel: "Cancel",
    changeCodexSession: "Change Codex session",
    noLimitsEnabled: "No usage limits enabled for this panel.",

    // Periods & metrics
    periodToday: "Today",
    periodWeek: "Week",
    periodMonth: "Month",
    periodAll: "All",
    rangeToday: "Today",
    rangeWeek: "Last 7 days",
    rangeMonth: "Last 30 days",
    rangeAll: "All time",
    metricTokens: "Tokens",
    metricRequests: "Requests",
    metricCost: "Cost",
    metricTurns: "Turns",
    metricActive: "Active",
    unitTokens: "tokens",
    unitRequests: "requests",
    unitTurns: "turns",
    unitSessions: "sessions",
    unitProjects: "projects",
    unitAgents: "agents",
    unitModels: "models",
    perReq: "/ req",
    noRequests: "No requests",

    // Summary & chart labels
    totalTokens: "Total tokens",
    requests: "Requests",
    totalCost: "Total cost",
    cacheHit: "Cache hit",
    cacheHitRate: "Cache hit rate",
    inShort: "In",
    outShort: "Out",
    writeShort: "Write",
    hitShort: "Hit",
    topModels: "Top models",
    noModelUsageRange: "No model usage in this range.",
    noModelUsageWindow: "No model usage in this window.",
    loadingStats: "Loading stats…",
    noUsageData: "No usage data found.",
    cacheIncluded: "cache included",
    cacheExcluded: "cache excluded",
    weeksUnit: "weeks",
    otherModel: "Other",
    newBadge: "New",
    retry: "Retry",
    reasoningInsideOutput: "reasoning inside output",
    allSources: "All sources",
    allProviders: "All providers",
    allModels: "All models",
    allProjects: "All projects",
    unknownSource: "Unknown source",
    unknownProvider: "Unknown provider",
    unknownModel: "Unknown model",
    unknownProject: "Unknown project",
    noUsageYetTitle: "No usage found yet",
    noUsageYetBody: "Enable a source and check its roots. Usage Monitor only reads local harness session files and never stores prompts or code.",
    loadingLocal: "Loading local stats",
    needsCollector: "Usage Monitor needs its collector",
    couldNotRefresh: "Could not refresh stats",
    couldNotPrepareTitle: "Could not prepare the dashboard",
    preparingTitle: "Preparing stats",
    scanStatusTitle: "Scan status",
    filesLabel: "Files",
    readLabel: "Read",
    unchangedLabel: "Unchanged",
    bytesLabel: "Bytes",
    warningsLabel: "Warnings",
    noWarnings: "No scan warnings.",
    noScanStats: "No scan stats",
    noScanErrors: "No scan errors",
    configSaved: "Configuration saved.",
    configSavedUnsaved: "Saved. Newer edits are still unsaved.",
    configReset: "Reset to the saved configuration.",
    configFormatted: "Formatted.",
    saved: "Saved",
    saveFailed: "Failed to save",

    // Dashboard navigation & sections
    tabOverview: "Overview",
    tabProjects: "Projects",
    tabAgents: "Agents",
    tabModels: "Models",
    viewAllBtn: "Explore →",
    viewAllLink: "Explore",
    topAgent: "Top agent",
    overviewTopModels: "Model Distribution",
    overviewAgentDist: "Agent Distribution",
    overviewTopProjects: "Active Projects",
    lifetimeTokens: "Lifetime tokens",
    peakDay: "Peak day",
    longestTask: "Longest task",
    longestStreak: "Longest streak",
    currentStreak: "Current streak",
    observedSpan: "Observed span",
    allTime: "All time",
    sectionLiveLimits: "Limits",
    sectionTokenUsage: "Overview",
    sectionModelUsage: "Models",
    sectionProjects: "Projects",
    sectionAgents: "Agents",
    projColProject: "Project",
    projColAgents: "Agents",
    projColSessions: "Sessions",
    projColTurns: "Turns",
    projColTokens: "Tokens",
    projColCost: "Cost",
    projColTime: "Active",
    projColLast: "Last active",
    projColStarted: "Started",
    projColAgent: "Agent",
    projColModel: "Model",
    projTurnsTip: "Turns count the model's replies (one per request).",
    projTimeTip: "Time between requests in a session, leaving out gaps over 10 minutes.",
    projAgents: "Agents Involved",
    projModels: "Models Used",
    projSessions: "Sessions",
    projFirst: "First",
    projNone: "No project activity in this period.",
    projMore: "{n} more projects",
    projUnknown: "{n} turns without a project",
    projSessionsMore: "Newest {shown} of {total} sessions",
    projTrendTitle: "Project Activity Trend",
    projShareTitle: "Project Share",
    projDirectoryTitle: "Projects",
    projActivityByAgent: "Activity by Agent",
    projSubpathsTitle: "Aggregated Paths",
    projRootPath: "Root",
    projHomeLabel: "~ (Home)",
    projCodexChatsLabel: "Codex Chats",
    projTempLabel: "Temp",
    projShowAll: "Show all ({n})",
    projShowLess: "Show top {n}",
    projAttributedNote: "{n} projects tracked",
    projUnattributedNote: "{tokens} ({reqs} turns) without project path",
    projRollupsExcludedNote: "Historical daily rollups lack project paths and are shown under Agents & Models.",
    projClickAgentTip: "Click to open in Agents view",
    projClickProjectTip: "Click to open in Projects view",
    agentTrendTitle: "Agent Usage Trend",
    trendOwnScale: "Each row on its own scale",
    recentSessions: "Recent sessions",
    colSessions: "Sessions",
    modelColModel: "Model",
    modelColUnit: "$ / M",
    modelColUnitTip: "Cost per million tokens",
    modelColChange: "vs prev.",
    trendTotal: "Total",
    trendShare: "Share",
    trendChange: "Recent",
    trendChangeDesc: "Last quarter of the window against the same span before it",
    trendNew: "new",
    trendLess: "Less",
    trendMore: "More",
    agentShareTitle: "Agent Share",
    agentDirectoryTitle: "Agents",
    agentActivityByModel: "Activity by Model",
    agentProjectsTitle: "Top Projects",
    agentModelsTitle: "Models Used",
    agentTokenCompTitle: "Token Composition",
    agentSessionsTitle: "Recent Sessions",
    agentAvgTokensTurn: "Tokens / turn",
    agentRollupNote: "Includes {tokens} ({reqs} reqs) from historical daily rollups without session detail",
    agentNone: "No agent activity in this period.",
    agentNoProjectSessions: "No project-attributed sessions in this period.",
    agentCountSummary: "{n} active agents",
    allAgents: "All agents",
    filterAgent: "Agent",
    filterProject: "Project",
    cacheReadLabel: "Cache read",
    cacheWriteLabel: "Cache write",
    shareLabel: "Share",
    prevPage: "Previous page",
    nextPage: "Next page",
    pageRange: "{from}–{to} of {total}",
    subpathsBadge: "{n} paths merged",
    rollupBadge: "+{tokens} rollup",
    projSubOverview: "Breakdown & Trend",
    projSubSessions: "Sessions",
    agentSubOverview: "Composition & Mix",
    agentSubActivity: "Trend & Sessions",
    tokensHistory: "Tokens History",
    heatDaily: "Daily",
    heatWeekly: "Weekly",
    heatCumulative: "Cumulative",
    less: "Less",
    more: "More",
    inWindow: "in window",
    input: "Input",
    output: "Output",
    topModel: "Top model",
    noModelUsage: "No model usage",
    filterProvider: "Provider",
    filterModel: "Model",
    filterMachine: "Machine",
    clearFilters: "Clear filters",
    leaderboardTitle: "Model Leaderboard",
    noPreviousPeriod: "No previous period",
    previousPrefix: "Previous",

    // Settings sections
    secGeneral: "General",
    secSubscriptions: "Subscriptions",
    cardSubscriptionsDesc: "Agent accounts and API keys. Pin any of them to the bottom bar or show it in the popover.",
    secSync: "Sync & Sources",
    secAdvanced: "Advanced",
    saveChanges: "Save changes",

    // Settings: General
    cardLanguageTitle: "Language",
    cardLanguageDesc: "Choose the interface language for Usage Monitor.",
    cardBarTitle: "Interface & Bottom Bar",
    cardBarDesc: "Language, and how live limits appear in the bottom bar and popover.",
    quotaDisplay: "Quota display",
    quotaDisplayDesc: "Show percentage consumed or percentage remaining before the next reset.",
    optUsed: "Used",
    optRemaining: "Remaining",
    barAlignment: "Bar alignment",
    barAlignmentDesc: "Horizontal alignment of indicators and hover card anchor along the bottom bar.",
    optLeft: "Left",
    optCenter: "Center",
    optRight: "Right",
    cardStatsTitle: "Stats & Popover",
    cardStatsDesc: "Shared analytics display settings for both the Stats dashboard and the hover popover.",
    heatmapPalette: "Heatmap palette",
    heatmapPaletteDesc: "Color progression used in the Tokens History heatmap.",
    optBlue: "Blue",
    optGreen: "Green",
    optPurple: "Purple",
    weekStartsOn: "Week starts on",
    weekStartsOnDesc: "First weekday column in the Tokens History calendar.",
    optSunday: "Sunday",
    optMonday: "Monday",
    timeZone: "Statistics time zone",
    timeZoneDesc: "Days run midnight to midnight in this zone on every machine: bottom bar, popover, Stats, and exports. Shared over WebDAV sync.",
    timeZoneSystem: "Follow system",
    includeCache: "Include cache tokens",
    includeCacheDesc: "Count cache read and cache creation tokens in totals and charts.",
    popoverRange: "Popover default range",
    popoverRangeDesc: "Default period shown when hovering the bottom bar's Stats summary.",
    popoverMetric: "Popover default metric",
    popoverMetricDesc: "Default measurement plotted in the popover's Top models chart.",
    autoRefresh: "Auto-refresh interval",
    autoRefreshDesc: "How often Stats refreshes in the background (30–3600 seconds).",
    unitSec: "sec",

    // Settings: Providers & Session
    cardProvidersDesc: "Track quota windows for signed-in agents. Pin subscriptions to the bottom bar or show them in the popover.",
    quotaAgentSubscriptions: "Accounts",
    quotaApi: "API Key",
    quotaApiSubscriptions: "Subscription",
    quotaApiPayAsYouGo: "Pay as you go",
    quotaApiEmpty: "No API keys added yet.",
    addApiKey: "Add API Key",
    apiKeyName: "Name",
    apiKeyUnnamed: "Key 1",
    apiKeyDefault: "Default",
    apiKeySetDefault: "Set as default",
    apiKeyEdit: "Edit",
    passwordShow: "Show password",
    passwordHide: "Hide password",
    apiKeyChooseVendor: "Choose a provider",
    apiKeyEnvTag: "Env",
    apiKeyNotSet: "Not configured",
    apiKeyRemove: "Remove",
    dragToReorder: "Drag to reorder",
    providerKeyEnvName: "Environment key",
    quotaKeyBudget: "Key budget remaining",
    quotaKeyUsed: "Key spend",
    cardApiProvidersDesc: "Check subscription quotas and pay-as-you-go balances across all tabs.",
    providerKey: "API Key",
    providerKeyShow: "Show API key",
    providerKeyHide: "Hide API key",
    providerKeyMissing: "API key not configured",
    providerKeyLocal: "API key stored on this device",
    providerKeyEnv: "API key from environment",
    providerKeyRequired: "Enter a valid API key",
    providerKeySaved: "API key saved on this device",
    providerKeyRemoved: "Saved API key removed",
    providerKeyRemove: "Remove saved key",
    alwaysShow: "Always show",
    panelLabel: "Panel",
    barLabel: "Bar",
    quotaWindows: "QUOTA WINDOWS",
    statusActive: "Active",
    cardSessionTitle: "Current Session",
    cardSessionDesc: "Live context window fill, call count, and compactions for the focused terminal.",
    showInPanel: "Show in panel",
    sessionContext: "Context",
    sessionContextDesc: "Context window fill percentage for the active session.",
    sessionCalls: "Calls",
    sessionCallsDesc: "Total model and tool calls recorded in this session.",
    sessionCompactions: "Compactions",
    sessionCompactionsDesc: "Number of context compactions during this session.",

    // Settings: Sync & Sources
    cardWebdavTitle: "Token Ledger Sync (WebDAV v2)",
    cardWebdavDesc: "Merges token usage from all your machines through a WebDAV folder.",
    autoSync: "Auto sync",
    autoSyncDesc: "Sync every 5 minutes in the background.",
    webdavAccount: "WebDAV account",
    webdavNotConfigured: "Not set up",
    webdavSetUp: "Set up",
    webdavUrlHint: "Use a folder of its own, apart from other sync data.",
    machineNameHint: "Renaming keeps this machine's history.",
    syncStatus: "Last sync",
    loadingSync: "Loading WebDAV sync configuration…",
    webdavUrl: "WebDAV URL",
    username: "Username",
    password: "Password",
    machineName: "Machine name",
    deviceId: "Device ID",
    save: "Save",
    syncNow: "Sync now",
    syncing: "Syncing…",
    syncingWebdav: "Syncing monthly shards with WebDAV…",
    notSyncedYet: "Not synced yet. Credentials are saved locally in Herdr's data folder (sync-config.json).",
    syncFailed: "Sync failed",
    syncedAt: "Synced",
    notCollected: "Not collected",
    cardSourcesTitle: "Local Sources",
    cardSourcesDesc: "Auto-detected local agent logs and databases ingested incrementally into Herdr's ledger.",
    noSources: "No sources in this configuration. Add one in the Advanced JSON editor.",
    noRoots: "No roots configured",

    // Settings: Advanced
    cardJsonTitle: "Configuration JSON",
    cardJsonDesc: "Direct access to Usage Monitor's underlying JSON configuration.",
    format: "Format",
    reset: "Reset",
    saveConfig: "Save configuration",
    dataNote: "Stats use a local SQLite ledger with native logs, read-only CC Switch import, and WebDAV v2 sync.",
  },

  zh: {
    // Navigation & headers
    appTitle: "Usage Monitor",
    settings: "设置",
    backBtn: "← 返回",
    backDashboard: "← 返回统计",
    settingsSubtitle: "统一管理底栏额度、统计面板、厂商配额与 WebDAV 云同步。",
    refresh: "↻ 刷新",
    refreshNow: "立即刷新",
    refreshing: "刷新中…",
    exportBtn: "导出",
    exporting: "导出中…",
    saving: "保存中…",
    preparing: "准备中…",
    updatedPrefix: "更新于",
    showingLastSnapshot: "显示上次快照",
    unavailable: "不可用",
    couldNotPrepare: "统计页面准备失败",
    openFullStats: "打开 Usage Monitor",
    openSettingsTab: "打开设置",
    openSettingsBtn: "打开设置",

    // Popover switcher & limits panel
    modeLimits: "额度",
    modeStats: "统计",
    thisSession: "当前会话",
    thisSessionInline: "当前会话",
    tokensToday7d: "今日 / 近 7 天 Token",
    accountBalance: "账户余额",
    chooseCodexSession: "选择 Codex 会话…",
    cancel: "取消",
    changeCodexSession: "切换 Codex 会话",
    noLimitsEnabled: "此面板暂未启用任何额度项。",

    // Periods & metrics
    periodToday: "今天",
    periodWeek: "近 7 天",
    periodMonth: "近 30 天",
    periodAll: "全部",
    rangeToday: "今天",
    rangeWeek: "近 7 天",
    rangeMonth: "近 30 天",
    rangeAll: "全部时间",
    metricTokens: "Tokens",
    metricRequests: "请求",
    metricCost: "成本",
    metricTurns: "对话",
    metricActive: "时长",
    unitTokens: "Token",
    unitRequests: "次请求",
    unitTurns: "次对话",
    unitSessions: "个会话",
    unitProjects: "个项目",
    unitAgents: "个 Agent",
    unitModels: "个模型",
    perReq: "/ 次",
    noRequests: "暂无请求",

    // Summary & chart labels
    totalTokens: "总 Token",
    requests: "请求次数",
    totalCost: "总成本",
    cacheHit: "缓存命中率",
    cacheHitRate: "缓存命中率",
    inShort: "输入",
    outShort: "输出",
    writeShort: "写入",
    hitShort: "命中",
    topModels: "热门模型",
    noModelUsageRange: "该时间范围内暂无模型用量。",
    noModelUsageWindow: "该窗口内暂无模型用量。",
    loadingStats: "正在加载统计数据…",
    noUsageData: "未找到用量数据。",
    cacheIncluded: "含缓存",
    cacheExcluded: "不含缓存",
    weeksUnit: "周",
    otherModel: "其他",
    newBadge: "新增",
    retry: "重试",
    reasoningInsideOutput: "推理（含在输出中）",
    allSources: "全部来源",
    allProviders: "全部厂商",
    allModels: "全部模型",
    allProjects: "全部项目",
    unknownSource: "未知来源",
    unknownProvider: "未知厂商",
    unknownModel: "未知模型",
    unknownProject: "未知项目",
    noUsageYetTitle: "暂未发现用量记录",
    noUsageYetBody: "请开启数据源并检查目录路径。本模块仅读取本地会话与统计数据库，不上传对话内容或代码。",
    loadingLocal: "正在加载本地统计",
    needsCollector: "统计数据加载器不可用",
    couldNotRefresh: "刷新统计失败",
    couldNotPrepareTitle: "统计页面准备失败",
    preparingTitle: "正在准备统计数据",
    scanStatusTitle: "扫描状态",
    filesLabel: "文件数",
    readLabel: "已读取",
    unchangedLabel: "未变化",
    bytesLabel: "读取量",
    warningsLabel: "警告",
    noWarnings: "暂无扫描警告。",
    noScanStats: "暂无扫描统计",
    noScanErrors: "无扫描错误",
    configSaved: "配置已保存。",
    configSavedUnsaved: "已保存，但仍有更新的未保存更改。",
    configReset: "已恢复为已保存的配置。",
    configFormatted: "已格式化。",
    saved: "已保存",
    saveFailed: "保存失败",

    // Dashboard navigation & sections
    tabOverview: "概览",
    tabProjects: "按项目",
    tabAgents: "按 Agent",
    tabModels: "按模型",
    viewAllBtn: "深入分析 →",
    viewAllLink: "深入分析",
    topAgent: "主力 Agent",
    overviewTopModels: "模型分布",
    overviewAgentDist: "Agent 分布",
    overviewTopProjects: "活跃项目",
    lifetimeTokens: "累计 Token",
    peakDay: "单日峰值",
    longestTask: "最长任务",
    longestStreak: "最长连续",
    currentStreak: "当前连续",
    observedSpan: "已记录跨度",
    allTime: "全部时间",
    sectionLiveLimits: "额度",
    sectionTokenUsage: "概览",
    sectionModelUsage: "模型",
    sectionProjects: "项目",
    sectionAgents: "Agent",
    projColProject: "项目",
    projColAgents: "Agent",
    projColSessions: "会话",
    projColTurns: "对话",
    projColTokens: "Token",
    projColCost: "成本",
    projColTime: "活跃时长",
    projColLast: "最近活跃",
    projColStarted: "开始",
    projColAgent: "Agent",
    projColModel: "模型",
    projTurnsTip: "对话次数按模型回复计数（每次请求算一次）。",
    projTimeTip: "会话内相邻两次请求的间隔累加，超过 10 分钟的空闲不算。",
    projAgents: "参与 Agent",
    projModels: "使用模型",
    projSessions: "最近会话",
    projFirst: "首次",
    projNone: "该筛选条件下暂无项目活动。",
    projMore: "另有 {n} 个项目",
    projUnknown: "{n} 次对话无项目路径",
    projSessionsMore: "显示最近 {shown} 个，共 {total} 个会话",
    projTrendTitle: "项目活跃趋势",
    projShareTitle: "项目占比",
    projDirectoryTitle: "项目排行",
    projActivityByAgent: "项目趋势（按 Agent 堆叠）",
    projSubpathsTitle: "聚合子路径",
    projRootPath: "根目录",
    projHomeLabel: "~（主目录）",
    projCodexChatsLabel: "Codex 临时对话",
    projTempLabel: "临时目录",
    projShowAll: "展开全部（共 {n} 个）",
    projShowLess: "收起至前 {n} 个",
    projAttributedNote: "已归类 {n} 个项目",
    projUnattributedNote: "另有 {tokens}（{reqs} 次对话）无项目路径",
    projRollupsExcludedNote: "历史按日汇总数据不含项目路径，可在「按 Agent」或「按模型」中查看完整统计。",
    projClickAgentTip: "点击跳转到该 Agent 详情",
    projClickProjectTip: "点击跳转到该项目详情",
    agentTrendTitle: "Agent 使用趋势",
    trendOwnScale: "每行按各自峰值缩放",
    recentSessions: "最近会话",
    colSessions: "会话",
    modelColModel: "模型",
    modelColUnit: "单价",
    modelColUnitTip: "每百万 Token 的成本",
    modelColChange: "环比",
    trendTotal: "总量",
    trendShare: "占比",
    trendChange: "近期",
    trendChangeDesc: "窗口最后四分之一与之前同等时长相比",
    trendNew: "新增",
    trendLess: "少",
    trendMore: "多",
    agentShareTitle: "Agent 占比对比",
    agentDirectoryTitle: "Agent 排行",
    agentActivityByModel: "用量趋势（按模型堆叠）",
    agentProjectsTitle: "关联项目",
    agentModelsTitle: "使用模型",
    agentTokenCompTitle: "Token 结构",
    agentSessionsTitle: "最近会话",
    agentAvgTokensTurn: "单次均耗",
    agentRollupNote: "包含 {tokens}（{reqs} 次请求）历史按日汇总（无单会话明细）",
    agentNone: "该筛选条件下暂无 Agent 用量记录。",
    agentNoProjectSessions: "该时间范围内暂无关联项目的明细会话。",
    agentCountSummary: "共 {n} 个活跃 Agent",
    allAgents: "全部 Agent",
    filterAgent: "Agent",
    filterProject: "项目",
    cacheReadLabel: "缓存命中",
    cacheWriteLabel: "缓存写入",
    shareLabel: "占比",
    prevPage: "上一页",
    nextPage: "下一页",
    pageRange: "{from}–{to} / 共 {total}",
    subpathsBadge: "归并 {n} 路径",
    rollupBadge: "含汇总 {tokens}",
    projSubOverview: "分布与趋势",
    projSubSessions: "最近会话",
    agentSubOverview: "结构与分布",
    agentSubActivity: "趋势与会话",
    tokensHistory: "Token 历史",
    heatDaily: "按天",
    heatWeekly: "按周",
    heatCumulative: "累计",
    less: "少",
    more: "多",
    inWindow: "窗口内",
    input: "输入",
    output: "输出",
    topModel: "主力模型",
    noModelUsage: "暂无模型记录",
    filterProvider: "厂商",
    filterModel: "模型",
    filterMachine: "机器",
    clearFilters: "清除筛选",
    leaderboardTitle: "模型排行",
    noPreviousPeriod: "无上一周期数据",
    previousPrefix: "上一周期",

    // Settings sections
    secGeneral: "常规",
    secSubscriptions: "订阅",
    cardSubscriptionsDesc: "Agent 登录账号与 API Key。任意一项都可常驻底栏或在浮板显示。",
    secSync: "同步与数据源",
    secAdvanced: "高级",
    saveChanges: "保存更改",

    // Settings: General
    cardLanguageTitle: "界面语言",
    cardLanguageDesc: "切换 Usage Monitor 界面的显示语言，立即生效。",
    cardBarTitle: "界面与底栏",
    cardBarDesc: "界面语言，以及底栏实时额度与浮板的显示方式。",
    quotaDisplay: "额度显示方式",
    quotaDisplayDesc: "显示已使用百分比或重置前剩余百分比。",
    optUsed: "已用",
    optRemaining: "剩余",
    barAlignment: "底栏对齐方式",
    barAlignmentDesc: "底栏额度指示器与浮板的水平对齐位置。",
    optLeft: "居左",
    optCenter: "居中",
    optRight: "居右",
    cardStatsTitle: "统计与浮板",
    cardStatsDesc: "统计面板与底栏浮板共用的统计与视觉选项。",
    heatmapPalette: "热力图配色",
    heatmapPaletteDesc: "Token 历史热力图的渐变色系。",
    optBlue: "蓝色",
    optGreen: "绿色",
    optPurple: "紫色",
    weekStartsOn: "每周起始日",
    weekStartsOnDesc: "Token 历史日历每周第一列对应的星期。",
    optSunday: "周日",
    optMonday: "周一",
    timeZone: "统计时区",
    timeZoneDesc: "所有电脑都按这个时区的 0 点到 24 点划分每一天，底栏、浮板、统计页和导出统一生效；开启 WebDAV 同步后自动同步到其他电脑。",
    timeZoneSystem: "跟随系统",
    includeCache: "计入缓存 Token",
    includeCacheDesc: "在总计和统计图中包含缓存读取与缓存写入 Token。",
    popoverRange: "浮板默认时间范围",
    popoverRangeDesc: "悬停底栏统计摘要时默认显示的时间范围。",
    popoverMetric: "浮板默认统计指标",
    popoverMetricDesc: "浮板模型用量堆叠图默认展示的指标维度。",
    autoRefresh: "后台自动刷新间隔",
    autoRefreshDesc: "统计数据后台刷新的周期（30–3600 秒）。",
    unitSec: "秒",

    // Settings: Providers & Session
    quotaAgentSubscriptions: "账户",
    quotaApi: "API Key",
    quotaApiSubscriptions: "订阅",
    quotaApiPayAsYouGo: "按量付费",
    quotaApiEmpty: "尚未添加 API Key。",
    addApiKey: "添加 API Key",
    apiKeyName: "名称",
    apiKeyUnnamed: "Key 1",
    apiKeyDefault: "默认",
    apiKeySetDefault: "设为默认",
    apiKeyEdit: "编辑",
    passwordShow: "显示密码",
    passwordHide: "隐藏密码",
    apiKeyChooseVendor: "选择服务商",
    apiKeyEnvTag: "环境变量",
    apiKeyNotSet: "未配置",
    apiKeyRemove: "移除",
    dragToReorder: "拖动排序",
    providerKeyEnvName: "环境变量 Key",
    quotaKeyBudget: "此 Key 剩余预算",
    quotaKeyUsed: "此 Key 已用金额",
    cardApiProvidersDesc: "查询订阅配额和按量付费余额，可跨标签显示。",
    providerKey: "API Key",
    providerKeyShow: "显示 API Key",
    providerKeyHide: "隐藏 API Key",
    providerKeyMissing: "尚未配置 API Key",
    providerKeyLocal: "API Key 已保存在本机",
    providerKeyEnv: "使用环境变量中的 API Key",
    providerKeyRequired: "请输入有效的 API Key",
    providerKeySaved: "API Key 已保存到本机",
    providerKeyRemoved: "已移除本机保存的 API Key",
    providerKeyRemove: "移除已保存的 Key",
    cardProvidersDesc: "追踪 Agent 登录账号的订阅额度，可跟随当前 Agent 或常驻底栏。",
    alwaysShow: "常驻底栏",
    panelLabel: "浮板显示",
    barLabel: "底栏",
    quotaWindows: "额度窗口",
    statusActive: "正常",
    cardSessionTitle: "当前会话",
    cardSessionDesc: "当前焦点终端的上下文占用、调用次数与压缩次数。",
    showInPanel: "在浮板显示",
    sessionContext: "上下文",
    sessionContextDesc: "当前会话的上下文窗口占用百分比。",
    sessionCalls: "调用次数",
    sessionCallsDesc: "当前会话记录的模型与工具总调用次数。",
    sessionCompactions: "压缩次数",
    sessionCompactionsDesc: "当前会话期间触发的上下文压缩次数。",

    // Settings: Sync & Sources
    cardWebdavTitle: "Token 账本云同步 (WebDAV v2)",
    cardWebdavDesc: "通过 WebDAV 合并各台电脑的 Token 用量。",
    autoSync: "自动同步",
    autoSyncDesc: "后台每 5 分钟同步一次。",
    webdavAccount: "WebDAV 账户",
    webdavNotConfigured: "未设置",
    webdavSetUp: "设置",
    webdavUrlHint: "建议用单独的子目录，不和其他同步数据混在一起。",
    machineNameHint: "改名不会拆分这台电脑的历史。",
    syncStatus: "上次同步",
    loadingSync: "正在读取 WebDAV 同步配置…",
    webdavUrl: "WebDAV 地址",
    username: "用户名",
    password: "密码",
    machineName: "设备名称",
    deviceId: "设备 ID",
    save: "保存",
    syncNow: "立即同步",
    syncing: "同步中…",
    syncingWebdav: "正在与 WebDAV 增量同步分片…",
    notSyncedYet: "尚未同步。凭据仅保存在本机 Herdr 数据目录（sync-config.json）。",
    syncFailed: "同步失败",
    syncedAt: "已同步",
    notCollected: "未采集",
    cardSourcesTitle: "本地数据源",
    cardSourcesDesc: "自动检测并增量采集本机 Agent 日志与数据库写入 Herdr 独立账本。",
    noSources: "当前未配置数据源，可在「高级」JSON 编辑器中添加。",
    noRoots: "未配置路径",

    // Settings: Advanced
    cardJsonTitle: "JSON 配置文件",
    cardJsonDesc: "直接查看和编辑 Usage Monitor 的底层 JSON 配置。",
    format: "格式化",
    reset: "重置",
    saveConfig: "保存配置",
    dataNote: "统计使用本机 SQLite 账本，支持原生日志、CC Switch 只读导入和 WebDAV v2 同步。",
  },
};

export function tr(lang = "en") {
  const table = DICT[lang] ?? DICT.en;
  return (key) => table[key] ?? DICT.en[key] ?? key;
}

export function rangeLabel(period, lang = "en") {
  const s = tr(lang);
  if (period === "day") return s("rangeToday");
  if (period === "week") return s("rangeWeek");
  if (period === "month") return s("rangeMonth");
  return s("rangeAll");
}

export function weeksSpanLabel(count, lang = "en") {
  return lang === "zh" ? `近 ${count} 周` : `${count} weeks`;
}

export function windowTotalLabel(value, lang = "en") {
  const compact = formatCompact(value, lang);
  return lang === "zh" ? `窗口内 ${compact}` : `${compact} in window`;
}

// Brand words keep their own casing; every other word is capitalized.
const MODEL_WORDS = {
  gpt: "GPT",
  glm: "GLM",
  mai: "MAI",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  xhigh: "XHigh",
};

/**
 * A model id as people say it: "claude-opus-5-5" → "Claude Opus 5.5",
 * "deepseek-v4-flash" → "DeepSeek V4 Flash", "gpt-6.2-sol" → "GPT-6.2 Sol".
 * Split version digits rejoin with a dot; a date stamp (0731) stays a word.
 */
export function prettyModelName(raw) {
  if (typeof raw !== "string" || !raw.trim()) return raw ?? "";
  // "vendor/model:free": the vendor repeats the model's brand; the tag is a word.
  const [base, tag] = raw.trim().replace(/^[^/]*\//, "").split(":");
  const parts = base.split(/[-_\s]+/).filter(Boolean);
  const words = [];
  for (const part of parts) {
    const prev = words[words.length - 1];
    // 5-5 → 5.5, 4-6 → 4.6: short numbers after a version join it.
    if (/^\d{1,2}$/.test(part) && prev && /^(\d+(\.\d+)?|[a-z]\d+(\.\d+)?)$/i.test(prev.raw) && !prev.joined) {
      prev.raw = `${prev.raw}.${part}`;
      prev.joined = true;
      continue;
    }
    words.push({ raw: part, joined: false });
  }
  if (tag) words.push({ raw: tag, joined: false });
  const text = words.map(({ raw: word }) => {
    const lower = word.toLowerCase();
    if (MODEL_WORDS[lower]) return MODEL_WORDS[lower];
    // A letter and a version: v4 → V4, m2.7 → M2.7, k2.6 → K2.6, hy3 → HY3.
    const versioned = /^([a-z]+)(\d.*)$/i.exec(word);
    if (versioned) {
      const head = versioned[1].toLowerCase();
      if (MODEL_WORDS[head]) return `${MODEL_WORDS[head]}${versioned[2]}`;
      return head.length <= 2
        ? `${head.toUpperCase()}${versioned[2]}`
        : `${head[0].toUpperCase()}${head.slice(1)}${versioned[2]}`;
    }
    return /^[a-z]/.test(word) ? `${word[0].toUpperCase()}${word.slice(1)}` : word;
  }).join(" ");
  // GPT is written with its version: GPT-6.2.
  return text.replace(/^GPT (\d)/, "GPT-$1");
}

export function modelDisplayName(name, lang = "en") {
  return name === "Other" ? tr(lang)("otherModel") : prettyModelName(name);
}

/** Shows Chinese compact unit alongside exact integer when >= 1万 so tooltips stay intuitive and exact. */
export function formatTooltipNumber(value, lang = "en") {
  const exact = formatInt(value);
  if (lang !== "zh") return exact;
  const compact = formatCompact(value, "zh");
  return compact === exact ? exact : `${compact}（${exact}）`;
}

export function localizeWindowLabel(label, lang = "en") {
  if (lang !== "zh" || typeof label !== "string") return label ?? "";
  return label
    .replace(/\b5-hour\b/g, "5 小时")
    .replace(/\bWeekly\b/g, "每周")
    .replace(/\bMonthly\b/g, "每月");
}

function localizeAgoPhrase(phrase) {
  if (phrase === "just now") return "刚刚";
  const m = /^(\d+)\s*(min|h|d)\s+ago$/.exec(phrase);
  if (!m) return phrase;
  const unit = m[2] === "min" ? "分钟" : m[2] === "h" ? "小时" : "天";
  return `${m[1]} ${unit}前`;
}

export function localizeLimitStatus(status, lang = "en") {
  if (lang !== "zh" || typeof status !== "string") return status ?? "";
  if (status === "loading…") return "加载中…";
  if (status === "API key rejected") return "服务商拒绝了此 API Key";
  if (status === "Couldn't read account balance") return "读取账户余额失败";
  if (status === "Couldn't read API plan usage") return "读取订阅用量失败";
  if (status === "reset, waiting for a new reading") return "已重置，等待新数据";
  if (status === "updated just now") return "刚刚更新";
  if (status.startsWith("updated ")) return `${localizeAgoPhrase(status.slice(8))}更新`;
  if (status === "synced just now") return "刚刚同步";
  if (status.startsWith("synced ")) return `${localizeAgoPhrase(status.slice(7))}同步`;
  if (status.startsWith("Last reading ")) return `上次数据：${localizeAgoPhrase(status.slice(13))}`;
  return status;
}

export function localizeTimeLeft(text, lang = "en") {
  if (lang !== "zh" || typeof text !== "string" || !text) return text ?? "";
  if (text === "<1m") return "<1分";
  return text
    .replace(/(\d+)d\s*(\d+)h/, "$1天$2时")
    .replace(/(\d+)h\s*(\d+)m/, "$1时$2分")
    .replace(/(\d+)m$/, "$1分");
}

const VERDICT_ZH = {
  "you're on pace": "消耗节奏正常",
  "you're using it up too fast": "消耗偏快",
  "you have room to spare": "额度充裕",
};

export function localizeTickHint(hint, lang = "en") {
  if (lang !== "zh" || typeof hint !== "string") return hint;
  const rem = /^Tick: (\d+)% of the time has passed\.\nYou have (\d+)% left, so (.+)\.$/.exec(hint);
  if (rem) return `刻度线：周期已过 ${rem[1]}%。\n当前剩余 ${rem[2]}%，${VERDICT_ZH[rem[3]] ?? rem[3]}。`;
  const used = /^Tick: (\d+)% of the time is left\.\nYou've used (\d+)%, so (.+)\.$/.exec(hint);
  if (used) return `刻度线：周期还剩 ${used[1]}%。\n当前已用 ${used[2]}%，${VERDICT_ZH[used[3]] ?? used[3]}。`;
  return hint;
}
