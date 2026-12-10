import { chmod, lstat, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validCredentialId } from "../limits/lib/api-accounts.js";

const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";

async function readJson(url, authorization, request) {
  try {
    const response = await request(url, {
      headers: { Authorization: authorization },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 401 || response.status === 403) return { issue: "invalid-key" };
    if (!response.ok) return { issue: "api-error" };
    return { body: await response.json() };
  } catch {
    // Keep response bodies and credentials outside the Herdr UI and logs.
  }
  return { issue: "api-error" };
}

async function readDeepSeekBalance(key, request) {
  const { body, issue } = await readJson(DEEPSEEK_BALANCE_URL, `Bearer ${key}`, request);
  const rows = body?.balance_infos;
  const balances = Array.isArray(rows) ? rows
    .filter((row) => /^(CNY|USD)$/.test(row?.currency) && /^-?\d+(\.\d+)?$/.test(row?.total_balance))
    .map((row) => `${row.total_balance} ${row.currency}`) : [];
  return balances.length ? { balances } : { issue: issue ?? "api-error" };
}

const usd = (amount) => `${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(amount)} USD`;

async function readOpenRouterBalance(key, request) {
  const auth = `Bearer ${key}`;
  const base = "https://openrouter.ai/api/v1";
  const credits = await readJson(`${base}/credits`, auth, request);
  const { total_credits: total, total_usage: used } = credits.body?.data ?? {};
  if (Number.isFinite(total) && Number.isFinite(used)) return { balances: [usd(total - used)] };
  // An inference key has its own optional cap. It cannot read account credits.
  if (credits.issue !== "invalid-key") return { issue: "api-error" };
  const info = await readJson(`${base}/key`, auth, request);
  const { limit_remaining: remaining, usage } = info.body?.data ?? {};
  if (Number.isFinite(remaining)) return { balances: [usd(remaining)], valueLabel: "quotaKeyBudget" };
  if (Number.isFinite(usage)) return { balances: [usd(usage)], valueLabel: "quotaKeyUsed" };
  return { issue: info.issue ?? "api-error" };
}

const FIVE_HOURS = 18000;
const WEEK = 604800;
const FIVE = { id: "five-hour", short: "5h", long: "5 hours", durationSec: FIVE_HOURS };
const WEEKLY = { id: "weekly", short: "wk", long: "Weekly", durationSec: WEEK };
const MONTHLY = { id: "monthly", short: "mo", long: "Monthly" };
const CYCLE = { id: "cycle", short: "cyc", long: "Current cycle" };

function numberOf(value) {
  if (typeof value === "string" && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : null;
}

function epoch(value) {
  const number = numberOf(value);
  if (number != null) return number > 0 ? Math.floor(number >= 1e12 ? number / 1000 : number) : null;
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? Math.floor(time / 1000) : null;
}

function windowReading(window, percent, reset) {
  if (percent == null) return null;
  return { ...window, percent: Math.max(0, Math.min(percent, 100)), resetsAt: epoch(reset) };
}

function windowReply(windows, issue) {
  const valid = windows.filter(Boolean);
  return valid.length ? { windows: valid } : { issue: issue ?? "api-error" };
}

function countPercent(total, remaining) {
  return total > 0 && remaining != null ? (total - remaining) / total * 100 : null;
}

async function readMiniMaxPlan(key, request) {
  const { body, issue } = await readJson("https://www.minimaxi.com/v1/token_plan/remains", `Bearer ${key}`, request);
  const rows = body?.model_remains;
  if (!Array.isArray(rows) || (body.base_resp && body.base_resp.status_code !== 0)) return { issue: issue ?? "api-error" };
  const row = rows.find((m) => m?.model_name === "general") ?? rows.find((m) => /^MiniMax-M|^text$/i.test(m?.model_name));
  if (!row) return { issue: "api-error" };
  const start = epoch(row.start_time);
  const end = epoch(row.end_time);
  const interval = start != null && end != null && Math.abs(end - start - FIVE_HOURS) < 60 ? FIVE : CYCLE;
  // This API's legacy *_usage_count fields hold remaining counts. Prefer the
  // explicit remaining percentage whenever MiniMax sends it.
  const percent = (prefix) => {
    const total = numberOf(row[`${prefix}_total_count`]);
    if (!(total > 0)) return null;
    const explicit = numberOf(row[`${prefix}_remaining_percent`]);
    return explicit == null ? countPercent(total, numberOf(row[`${prefix}_usage_count`])) : 100 - explicit;
  };
  return windowReply([
    windowReading(interval, percent("current_interval"), row.end_time),
    windowReading(WEEKLY, percent("current_weekly"), row.weekly_end_time),
  ]);
}

async function readZhipuPlan(key, request) {
  const { body, issue } = await readJson("https://open.bigmodel.cn/api/monitor/usage/quota/limit", key, request);
  const limits = body?.data?.limits;
  if (!Array.isArray(limits) || body.success === false) return { issue: issue ?? "api-error" };
  const windows = new Map();
  for (const row of limits) {
    if (!["TOKENS_LIMIT", "CREDIT_LIMIT"].includes(row?.type)) continue;
    const unit = numberOf(row.unit);
    const slot = unit === 3 ? FIVE : unit === 6 ? WEEKLY : row.type === "TOKENS_LIMIT" && unit == null ? FIVE : null;
    if (!slot) continue;
    const reading = windowReading(slot, numberOf(row.percentage), row.nextResetTime);
    if (reading && (!windows.has(slot.id) || row.type === "CREDIT_LIMIT")) windows.set(slot.id, reading);
  }
  return windowReply([...windows.values()]);
}

async function readKimiPlan(key, request) {
  const { body, issue } = await readJson("https://api.kimi.com/coding/v1/usages", `Bearer ${key}`, request);
  if (!body) return { issue };
  const { usages, limits, usage } = body;
  const rate = Array.isArray(limits) ? limits.find((row) => row?.window?.timeUnit === "TIME_UNIT_MINUTE" && numberOf(row.window.duration) === 300)?.detail : null;
  const ratio = (row) => {
    const used = numberOf(row?.used_ratio ?? row?.usedRatio);
    return used == null ? null : used * 100;
  };
  const counts = (row) => {
    const limit = numberOf(row?.limit);
    const used = numberOf(row?.used);
    return limit > 0 && used != null ? used / limit * 100 : countPercent(limit, numberOf(row?.remaining));
  };
  const reset = (row) => row?.reset_time ?? row?.resetTime ?? row?.reset_at ?? row?.resetAt;
  const short = usages?.limit_5h ?? usages?.limit5h;
  const weekly = usages?.limit_7d ?? usages?.limit7d;
  const monthly = usages?.limit_month_total ?? usages?.limitMonthTotal;
  return windowReply([
    windowReading(FIVE, counts(rate) ?? ratio(short), reset(rate) ?? reset(short)),
    windowReading(WEEKLY, ratio(weekly), reset(weekly)),
    windowReading(MONTHLY, ratio(monthly), reset(monthly)),
    !weekly && !monthly ? windowReading(CYCLE, counts(usage), reset(usage)) : null,
  ]);
}

const providers = new Map([
  ["deepseek", { envKey: "DEEPSEEK_API_KEY", read: readDeepSeekBalance }],
  ["openrouter", { envKey: "OPENROUTER_API_KEY", read: readOpenRouterBalance }],
  ["minimax-plan", { envKey: "MINIMAX_PLAN_API_KEY", read: readMiniMaxPlan }],
  ["zhipu-plan", { envKey: "ZHIPU_PLAN_API_KEY", read: readZhipuPlan }],
  ["kimi-plan", { envKey: "KIMI_PLAN_API_KEY", read: readKimiPlan }],
]);

const keysDir = (dataDir) => join(dataDir, "provider-keys");

export async function prepareProviderKeys(dataDir) {
  const dir = keysDir(dataDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid provider key directory");
  if (process.platform !== "win32") await chmod(dir, 0o700);
  return dir;
}

export async function readProviderBalance({ id, credentialId = id, dataDir, env = process.env, request = fetch }) {
  const provider = providers.get(id);
  if (!provider || !validCredentialId(id, credentialId)) return null;

  let saved = "";
  try {
    saved = (await readFile(join(keysDir(dataDir), `${credentialId}.key`), "utf8")).trim();
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const key = saved || (credentialId === id ? env[provider.envKey]?.trim() : null);
  if (!key) return null;
  const keySource = saved ? "saved" : "environment";
  return { keySource, ...await provider.read(key, request) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, dataDir, id, credentialId] = process.argv;
  if (action === "prepare") {
    await prepareProviderKeys(dataDir);
  } else if (action === "read") {
    const result = await readProviderBalance({ id, credentialId, dataDir });
    if (result) console.log(JSON.stringify(result));
    else process.exitCode = 127;
  } else {
    process.exitCode = 2;
  }
}
