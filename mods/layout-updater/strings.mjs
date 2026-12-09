export const copy = {
  en: {
    title: "Layout and mod updates", minutesAgo: " min ago", hoursAgo: " hr ago", ready: "Ready to check", current: "Up to date", available: "Update available",
    updated: "Update installed", installed: "Installed", latest: "GitHub main", checked: "Last checked", unknown: "—",
    check: "Check for updates", install: "Install update", retry: "Check again", download: "Downloading",
    validate: "Validating", installPhase: "Installing", checkPhase: "Checking", details: "Update details",
    auto: "Automatic updates", autoHelp: "Every 15 minutes. Skips locally edited packages.", history: "Last installation",
    backup: "Backup", added: "Added", removed: "Removed", changed: "Updated", none: "No component changes",
    review: "Review before installing", confirm: "Back up and install", cancel: "Cancel",
    affected: "These components will be replaced. A backup will be saved first.",
    missingGit: "Git is required.", missingNode: "Node.js 22.15 or later is required.",
    incompatible: "GitHub main has no compatible bundle yet.", timeout: "The update timed out.",
    failed: "Could not complete the update.", invalid: "The downloaded bundle failed validation.",
    local: "Local changes need review.", diverged: "The installed revision differs from GitHub history.",
    busy: "Another update is running",
  },
  zh: {
    title: "布局与 Mod 更新", minutesAgo: " 分钟前", hoursAgo: " 小时前", ready: "等待检查更新", current: "已是最新", available: "有新版可用",
    updated: "更新已安装", installed: "本机版本", latest: "GitHub main", checked: "上次检查", unknown: "—",
    check: "检查更新", install: "安装更新", retry: "重新检查", download: "正在下载",
    validate: "正在校验", installPhase: "正在安装", checkPhase: "正在检查", details: "更新详情",
    auto: "自动更新", autoHelp: "每 15 分钟检查一次。遇到本地改动会跳过。", history: "上次安装",
    backup: "备份位置", added: "新增", removed: "移除", changed: "更新", none: "组件无变更",
    review: "确认覆盖范围", confirm: "备份并安装", cancel: "取消",
    affected: "以下项目会被替换，安装前会保存备份。",
    missingGit: "需要安装 Git。", missingNode: "需要 Node.js 22.15 或以上版本。",
    incompatible: "GitHub main 暂无兼容的安装包。", timeout: "更新超时。",
    failed: "更新未完成。", invalid: "下载的安装包未通过校验。",
    local: "有本地改动，需要确认。", diverged: "本机版本与 GitHub 的提交历史不同。",
    busy: "已有更新在运行",
  },
};

export const statusKey = {
  ready: "ready", current: "current", available: "available", updated: "updated", busy: "busy",
  "local-changes": "local", diverged: "diverged", "missing-git": "missingGit", "missing-node": "missingNode",
  incompatible: "incompatible", timeout: "timeout", failed: "failed", "validation-failed": "invalid",
};

export const phaseKey = { check: "checkPhase", download: "download", validate: "validate", install: "installPhase" };
