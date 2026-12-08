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
    unitTokens: "tokens",
    unitRequests: "requests",
    unitSessions: "sessions",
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

    // Dashboard sections & cards
    lifetimeTokens: "Lifetime tokens",
    peakDay: "Peak day",
    longestTask: "Longest task",
    longestStreak: "Longest streak",
    currentStreak: "Current streak",
    observedSpan: "Observed span",
    allTime: "All time",
    sectionLiveLimits: "Limits",
    sectionTokenUsage: "Stats",
    sectionModelUsage: "Model usage",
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
    githubUpdateTitle: "Usage Monitor updates",
    githubUpdateNow: "Check and update",
    githubUpdateAuto: "Automatic updates",
    githubUpdateAutoDesc: "Check GitHub every 15 minutes while Usage Monitor is running.",
    githubUpdateReady: "Ready to check for updates.",
    githubUpdateCurrent: "Usage Monitor is up to date.",
    githubUpdateUpdated: "Usage Monitor updated.",
    githubUpdateBusy: "Checking for updates…",
    githubUpdateDiverged: "The installed version and GitHub main have diverged. The installed version was kept.",
    githubUpdateLocalChanges: "The installed version contains local changes. Publish them before updating.",
    githubUpdateMissingGit: "Git is required to check for updates.",
    githubUpdateMissingNode: "Node.js 22.15 or later is required to check for updates.",
    githubUpdateValidationFailed: "The new version failed Herdr validation.",
    githubUpdateUnknownInstall: "The installed version could not be matched. Install with the repository sync script.",
    githubUpdateIncompatible: "GitHub main does not contain a compatible Usage Monitor version.",
    githubUpdateTimeout: "The update timed out. Try again.",
    githubUpdateFailed: "Could not update from GitHub.",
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
    todayStartsAt: "Today starts at",
    todayStartsAtDesc: "Hour when Today resets across the bottom bar, popover, and Stats dashboard.",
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
    cardWebdavDesc: "Syncs Herdr's standalone usage ledger via immutable monthly shards every 5 minutes — never writes to CC Switch and protects against reinstall wipes.",
    autoSync: "Auto sync",
    loadingSync: "Loading WebDAV sync configuration…",
    webdavUrl: "WebDAV URL (separate directory for token history)",
    username: "Username",
    password: "Password",
    machineName: "Machine display name (renaming preserves history)",
    deviceId: "Device ID",
    save: "Save",
    syncNow: "Sync now",
    syncing: "Syncing…",
    syncingWebdav: "Syncing monthly shards with WebDAV…",
    notSyncedYet: "Not synced yet. Credentials are saved locally in Herdr's data folder (sync-config.json).",
    syncFailed: "Sync failed",
    syncedAt: "Synced",
    cardRemoteTitle: "Remote Machines (Herdr)",
    cardRemoteDesc: "Usage collected over Herdr core connections; only token counts come back, never transcripts.",
    noRemoteMachines: "No other machines are connected to Herdr.",
    notCollected: "Not collected",
    cardSourcesTitle: "Local Sources",
    cardSourcesDesc: "Native agent log directories ingested incrementally into Herdr's ledger (supplemented read-only by CC Switch if installed).",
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
    unitTokens: "Token",
    unitRequests: "次请求",
    unitSessions: "个会话",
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

    // Dashboard sections & cards
    lifetimeTokens: "累计 Token",
    peakDay: "单日峰值",
    longestTask: "最长任务",
    longestStreak: "最长连续",
    currentStreak: "当前连续",
    observedSpan: "已记录跨度",
    allTime: "全部时间",
    sectionLiveLimits: "额度",
    sectionTokenUsage: "统计",
    sectionModelUsage: "模型用量",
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
    githubUpdateTitle: "Usage Monitor 更新",
    githubUpdateNow: "检查并更新",
    githubUpdateAuto: "自动更新",
    githubUpdateAutoDesc: "Usage Monitor 运行时，每 15 分钟检查一次 GitHub。",
    githubUpdateReady: "可检查 GitHub 上的新版本。",
    githubUpdateCurrent: "当前已是最新版本。",
    githubUpdateUpdated: "Usage Monitor 已更新。",
    githubUpdateBusy: "正在检查更新…",
    githubUpdateDiverged: "本机版本与 GitHub main 已分叉，已保留本机版本。",
    githubUpdateLocalChanges: "当前版本包含本地改动，请先发布这些改动。",
    githubUpdateMissingGit: "检查更新需要已安装的 Git。",
    githubUpdateMissingNode: "检查更新需要 Node.js 22.15 或以上版本。",
    githubUpdateValidationFailed: "新版未通过 Herdr 校验。",
    githubUpdateUnknownInstall: "无法确认当前版本，请先用仓库同步脚本安装。",
    githubUpdateIncompatible: "GitHub main 中没有兼容的 Usage Monitor 版本。",
    githubUpdateTimeout: "更新超时，可以重试。",
    githubUpdateFailed: "无法从 GitHub 更新。",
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
    todayStartsAt: "今日重置时间",
    todayStartsAtDesc: "设定「今天」的起始小时（如 04:00 可把凌晨编程计入当天），底栏、浮板与统计页面同步生效。",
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
    cardWebdavDesc: "通过不可变月分片协议每 5 分钟同步 Herdr 独立账本（ledger.db），绝不回写 CC Switch 数据库，重装设备也不会误覆盖云端历史。",
    autoSync: "自动同步",
    loadingSync: "正在读取 WebDAV 同步配置…",
    webdavUrl: "WebDAV 地址（建议单独子目录，避免与配置同步冲突）",
    username: "用户名",
    password: "密码",
    machineName: "设备显示名称（改名不分裂历史）",
    deviceId: "设备 ID",
    save: "保存",
    syncNow: "立即同步",
    syncing: "同步中…",
    syncingWebdav: "正在与 WebDAV 增量同步分片…",
    notSyncedYet: "尚未同步。凭据仅保存在本机 Herdr 数据目录（sync-config.json）。",
    syncFailed: "同步失败",
    syncedAt: "已同步",
    cardRemoteTitle: "远程机器 (Herdr)",
    cardRemoteDesc: "通过 Herdr Core 聚合远程机器用量，仅回传 Token 统计，绝不传输对话原文。",
    noRemoteMachines: "当前未连接其他 Herdr 远程机器。",
    notCollected: "未采集",
    cardSourcesTitle: "本地数据源",
    cardSourcesDesc: "增量直采本地 Agent 会话日志写入 Herdr 独立账本（若本机装有 CC Switch 会额外只读补齐历史与代理流量）。",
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

export function modelDisplayName(name, lang = "en") {
  return name === "Other" ? tr(lang)("otherModel") : name;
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
