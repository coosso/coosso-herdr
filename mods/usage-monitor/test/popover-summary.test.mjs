import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rowsFromCcSwitch } from "../stats/core/ccswitch.mjs";
import {
  dayLabel,
  derivePopoverSummary,
  formatCompact,
  formatCostCompact,
  formatDuration,
  heatmapTooltip,
  monthLabel,
  weekdayLabels,
} from "../stats/analytics.js";
import { agentColor, chartBucketTitle, chartXLabel, formatHour, modelColorMap } from "../shared/chart.js";
import {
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
} from "../shared/i18n.js";
import { effectivePrefs, setDayStartHour, setLanguage, setStatsMetric, setStatsPeriod } from "../limits/lib/prefs.js";

describe("unified popover summary & shared chart helpers", () => {
  it("derives day/week/month/all summaries from CC Switch rows with dayStartHour", () => {
    const lateNight = new Date(2026, 11, 5, 1, 30, 0);
    const evening = new Date(2026, 11, 4, 21, 0, 0);
    const rows = rowsFromCcSwitch([
      {
        app_type: "claude",
        model: "claude-opus-5-5",
        pricing_model: "claude-opus-5-5",
        session_id: "s1",
        created_at: Math.floor(evening.getTime() / 1000),
        input_token_semantics: 0,
        input_tokens: 1000,
        output_tokens: 500,
        cache_read_tokens: 2000,
        cache_creation_tokens: 100,
        total_cost_usd: 1.5,
      },
      {
        app_type: "codex",
        model: "gpt-6.2-sol",
        pricing_model: "gpt-6.2-sol",
        session_id: "s2",
        created_at: Math.floor(lateNight.getTime() / 1000),
        input_token_semantics: 1,
        input_tokens: 3000,
        output_tokens: 400,
        cache_read_tokens: 2000,
        cache_creation_tokens: 0,
        total_cost_usd: 2.0,
      },
    ], [], [], { dayStartHour: 4 });

    const summary = derivePopoverSummary({ rows, dataSource: "ccswitch" }, { dayStartHour: 4, today: "2026-12-04" });
    assert.equal(summary.today, "2026-12-04");
    assert.equal(summary.periods.day.totals.total, 3600 + 3400);
    assert.equal(summary.periods.day.totals.cost, 3.5);
    assert.equal(summary.periods.day.series.tokens.granularity, "hour");
    assert.equal(summary.periods.day.series.tokens.weeks.length, 24);
    assert.equal(summary.periods.day.series.tokens.weeks[0].label, "4h");
    assert.equal(summary.periods.week.series.cost.weeks.length, 7);
    assert.equal(summary.periods.month.series.requests.weeks.length, 30);
    assert.equal(summary.periods.all.series.tokens.weeks.length, 26);
  });

  it("assigns vendor-anchored colors stepped tightly by model strength", () => {
    const colors = modelColorMap([
      "claude-opus-5-5",
      "gpt-6.1-sol",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "claude-sonnet-5-5",
      "deepseek-flash",
      "deepseek-v4-pro",
      "gemini-4-neon",
      "Other",
    ]);
    assert.equal(colors.get("claude-opus-5-5"), "#df7a57");
    assert.notEqual(colors.get("claude-sonnet-5-5"), "#df7a57");
    assert.equal(colors.get("gpt-6.2-sol"), "#aab0d2");
    assert.notEqual(colors.get("gpt-6.1-sol"), colors.get("gpt-6.2-sol"));
    assert.notEqual(colors.get("gpt-6.1-terra"), colors.get("gpt-6.1-sol"));
    assert.equal(colors.get("deepseek-v4-pro"), "#5b8cf5");
    assert.notEqual(colors.get("deepseek-v4-pro"), colors.get("deepseek-flash"));
    assert.equal(colors.get("gemini-4-neon"), "#38be84");
    assert.equal(agentColor("antigravity"), "#4f8ef7");
    assert.equal(colors.get("Other"), "#505b6d");
    // Order-independent: swapping input order keeps every model's color stable.
    const reversed = modelColorMap(["gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.1-sol"]);
    assert.equal(reversed.get("gpt-6.2-sol"), colors.get("gpt-6.2-sol"));
    assert.equal(reversed.get("gpt-6.1-sol"), colors.get("gpt-6.1-sol"));
    assert.equal(reversed.get("gpt-6.1-terra"), colors.get("gpt-6.1-terra"));
  });

  it("renders Sunday-aligned calendar X-axis labels and hour strings", () => {
    assert.equal(formatHour(4), "04:00");
    assert.equal(formatHour(99), "23:00");
    const monthDays = Array.from({ length: 30 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, 6 + i));
      const start = d.toISOString().slice(0, 10);
      return { start, label: `${start.slice(5)}` };
    });
    const shown = monthDays.map((_, i) => chartXLabel(monthDays, i, "day")).filter(Boolean);
    assert.deepEqual(shown, ["11-08", "11-15", "11-22", "11-29"]);
  });

  it("persists statsPeriod, statsMetric, dayStartHour, and language in prefs", () => {
    const p0 = effectivePrefs();
    assert.equal(p0.statsPeriod, "day");
    assert.equal(p0.statsMetric, "tokens");
    assert.equal(p0.dayStartHour, 0);
    assert.equal(p0.language, "en");
    assert.equal(setStatsPeriod(p0, "all").statsPeriod, "all");
    assert.equal(setStatsMetric(p0, "cost").statsMetric, "cost");
    assert.equal(effectivePrefs({ insightsPeriod: "month", insightsMetric: "requests" }).statsPeriod, "month");
    assert.equal(effectivePrefs({ insightsPeriod: "month", insightsMetric: "requests" }).statsMetric, "requests");
    assert.equal(setDayStartHour(p0, 6).dayStartHour, 6);
    assert.equal(setLanguage(p0, "zh").language, "zh");
    assert.equal(setLanguage(p0, "bogus").language, "en");
  });

  it("translates UI labels cleanly between English and Chinese", () => {
    assert.equal(tr("en")("appTitle"), "Usage Monitor");
    assert.equal(tr("en")("modeLimits"), "Limits");
    assert.equal(tr("en")("modeStats"), "Stats");
    assert.equal(tr("en")("sectionLiveLimits"), "Limits");
    assert.equal(tr("en")("sectionTokenUsage"), "Overview");
    assert.equal(tr("en")("sectionModelUsage"), "Models");
    assert.equal(tr("zh")("appTitle"), "Usage Monitor");
    assert.equal(tr("zh")("modeLimits"), "额度");
    assert.equal(tr("zh")("modeStats"), "统计");
    assert.equal(tr("zh")("sectionLiveLimits"), "额度");
    assert.equal(tr("zh")("sectionTokenUsage"), "概览");
    assert.equal(tr("zh")("sectionModelUsage"), "模型");
    assert.equal(rangeLabel("week", "en"), "Last 7 days");
    assert.equal(rangeLabel("week", "zh"), "近 7 天");
    assert.equal(weeksSpanLabel(26, "zh"), "近 26 周");
    assert.equal(modelDisplayName("Other", "zh"), "其他");
    assert.equal(modelDisplayName("Other", "en"), "Other");
  });

  it("formats Chinese compact numbers using 万 / 亿 / 万亿 and localizes chart descriptions", () => {
    assert.equal(formatCompact(0, "zh"), "0");
    assert.equal(formatCompact(850, "zh"), "850");
    assert.equal(formatCompact(4500, "zh"), "4,500");
    assert.equal(formatCompact(9999, "zh"), "9,999");
    assert.equal(formatCompact(9999.5, "zh"), "1万");
    assert.equal(formatCompact(10000, "zh"), "1万");
    assert.equal(formatCompact(12345, "zh"), "1.23万");
    assert.equal(formatCompact(123456, "zh"), "12.3万");
    assert.equal(formatCompact(1234567, "zh"), "123万");
    assert.equal(formatCompact(12345678, "zh"), "1235万");
    assert.equal(formatCompact(99994999, "zh"), "9999万");
    assert.equal(formatCompact(99995000, "zh"), "1亿");
    assert.equal(formatCompact(247000000, "zh"), "2.47亿");
    assert.equal(formatCompact(1560000000, "zh"), "15.6亿");
    assert.equal(formatCompact(1230000000000, "zh"), "1.23万亿");
    // English keeps K/M/B/T
    assert.equal(formatCompact(12500000, "en"), "12.5M");
    assert.equal(formatCompact(2470000000, "en"), "2.47B");
    // Cost compact avoids $1.5K in Chinese and switches at 1万
    assert.equal(formatCostCompact(1500, "zh"), "$1500");
    assert.equal(formatCostCompact(12500, "zh"), "$1.25万");
    assert.equal(formatCostCompact(1500, "en"), "$1.5K");
    // Tooltip numbers & window totals
    assert.equal(formatTooltipNumber(450, "zh"), "450");
    assert.equal(formatTooltipNumber(12345, "zh"), "1.23万（12,345）");
    assert.equal(windowTotalLabel(247000000, "zh"), "窗口内 2.47亿");
    // Chart axes, bucket titles, heatmap labels & durations
    assert.equal(chartXLabel([{ start: "2026-12-05", label: "4h" }], 0, "hour", "zh"), "4时");
    assert.equal(chartXLabel([{ start: "2026-12-05", label: "Dec 5" }], 0, "day", "zh"), "12月5日");
    assert.equal(chartBucketTitle({ start: "2026-12-05", label: "4h" }, "hour", "zh"), "今天 04:00–04:59");
    assert.equal(chartBucketTitle({ start: "2026-12-05" }, "day", "zh"), "2026年12月5日 周六");
    assert.equal(chartBucketTitle({ start: "2026-11-29" }, "week", "zh"), "2026年11月29日 当周");
    assert.equal(heatmapTooltip({ date: "2026-12-05", weekStart: "2026-11-29", value: 12500000, future: false }, "daily", "zh"), "12月5日\n1250万 Token");
    assert.equal(heatmapTooltip({ date: "2026-12-05", weekStart: "2026-11-29", value: 247000000, future: false }, "weekly", "zh"), "11月29日 当周\n2.47亿 Token");
    assert.equal(monthLabel("2026-12-01", "zh"), "12月");
    assert.deepEqual(weekdayLabels(0, "zh"), ["周日", "", "周二", "", "周四", "", "周六"]);
    assert.equal(dayLabel("2026-12-05", { lang: "zh" }), "2026年12月5日");
    assert.equal(formatDuration(90 * 60 * 1000, "zh"), "1时30分");
    // Limit panel / dashboard row localization
    assert.equal(localizeWindowLabel("5-hour", "zh"), "5 小时");
    assert.equal(localizeWindowLabel("Weekly · Sonnet", "zh"), "每周 · Sonnet");
    assert.equal(localizeWindowLabel("5-hour · Gemini", "zh"), "5 小时 · Gemini");
    assert.equal(localizeLimitStatus("updated just now", "zh"), "刚刚更新");
    assert.equal(localizeLimitStatus("updated 5 min ago", "zh"), "5 分钟前更新");
    assert.equal(localizeLimitStatus("Last reading 2 h ago", "zh"), "上次数据：2 小时前");
    assert.equal(localizeTimeLeft("3d 22h", "zh"), "3天22时");
    assert.equal(localizeTimeLeft("<1m", "zh"), "<1分");
    assert.equal(
      localizeTickHint("Tick: 42% of the time has passed.\nYou have 72% left, so you're on pace.", "zh"),
      "刻度线：周期已过 42%。\n当前剩余 72%，消耗节奏正常。",
    );
  });
});
