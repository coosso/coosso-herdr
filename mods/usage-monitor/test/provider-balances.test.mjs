import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareProviderKeys, readProviderBalance } from "../helpers/account-balances.mjs";
import { focusModels } from "../limits/lib/focus.js";
import { QUOTA_GROUP, quotaSections } from "../limits/lib/quota-groups.js";
import { removeApiAccount, withApiAccounts } from "../limits/lib/api-accounts.js";
import { apiOnBar, effectivePrefs, toggleApiOnBar } from "../limits/lib/prefs.js";
import { cardModel } from "../limits/lib/view.js";
import { PROVIDERS } from "../limits/providers/index.js";
const deepseek = PROVIDERS.find((p) => p.id === "deepseek");

test("DeepSeek uses the local provider key and its official endpoint", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "provider-balances-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const dir = await prepareProviderKeys(dataDir);
  if (process.platform !== "win32") assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await writeFile(join(dir, "deepseek.key"), "saved-example\n");
  let query;
  const request = async (url, opts) => {
    query = [String(url), opts.headers.Authorization, opts.redirect];
    return { ok: true, json: async () => ({ is_available: false, balance_infos: [{ currency: "CNY", total_balance: "0.00" }] }) };
  };
  const env = { DEEPSEEK_API_KEY: "env-example" };
  const response = await readProviderBalance({ id: "deepseek", dataDir, env, request });
  assert.deepEqual(query, ["https://api.deepseek.com/user/balance", "Bearer saved-example", "error"]);
  assert.deepEqual(response, { keySource: "saved", balances: ["0.00 CNY"] });
  await writeFile(join(dir, "deepseek.key"), "");
  assert.equal((await readProviderBalance({ id: "deepseek", dataDir, env, request })).keySource, "environment");
  assert.equal(query[1], "Bearer env-example");
  query = null;
  assert.equal(await readProviderBalance({ id: "deepseek", dataDir, env: {}, request }), null);
  assert.equal(query, null);
});

test("removed agent limits stay hidden and a DeepSeek balance applies across tabs", () => {
  assert.deepEqual(PROVIDERS.filter((p) => !p.quotaGroup).map((p) => p.id), ["claude", "codex", "agy"]);
  const report = deepseek.parse(JSON.stringify({ keySource: "saved", balances: ["0.00 CNY"] }), 5);
  const cached = { report };
  const states = { deepseek: cached, pi: cached, opencode: cached, "opencode-go": cached };
  const prefs = effectivePrefs({ alwaysShow: ["pi", "opencode", "opencode-go"] });
  for (const app of ["pi", "opencode", "opencode-go"]) {
    const models = focusModels({ app }, PROVIDERS, states, 5, { prefs });
    assert.deepEqual(models.map((m) => [m.providerId, m.balance]), [["deepseek", "0.00 CNY"]]);
    assert.deepEqual(focusModels({ app }, PROVIDERS, states, 5, { prefs: effectivePrefs({ hidden: ["deepseek"] }) }), []);
  }
  assert.equal(cardModel(states, 5, [deepseek], prefs).groups[0].balance, "0.00 CNY");
  assert.deepEqual(cardModel({}, 5, [deepseek], prefs).groups, []);
});

test("the API catalog separates subscription keys from pay-as-you-go keys", () => {
  assert.deepEqual(PROVIDERS.filter((p) => p.quotaGroup === QUOTA_GROUP.API_MODEL).map((p) => p.id), ["deepseek", "openrouter"]);
  assert.deepEqual(PROVIDERS.filter((p) => p.quotaGroup === QUOTA_GROUP.API_PLAN).map((p) => p.id), ["minimax-plan", "zhipu-plan", "kimi-plan"]);
});

test("named keys of the same vendor have separate readings and one default on the bar", () => {
  const work = "api-deepseek-work";
  const sandbox = "api-deepseek-sandbox";
  const config = { entries: {
    [work]: { vendor: "deepseek", name: "工作" },
    [sandbox]: { vendor: "deepseek", name: "测试" },
  }, defaults: { deepseek: sandbox } };
  const providers = withApiAccounts(PROVIDERS, config);
  const reading = (balance) => ({ report: deepseek.parse(JSON.stringify({ keySource: "saved", balances: [balance] }), 5) });
  const states = { deepseek: reading("10 CNY"), [work]: reading("20 CNY"), [sandbox]: reading("30 CNY") };
  const prefs = effectivePrefs({ panelHidden: ["claude", "codex", "agy"] });
  assert.deepEqual(focusModels({ app: "pi" }, providers, states, 5, { prefs }).map((m) => [m.providerId, m.balance]), [[sandbox, "30 CNY"]]);
  assert.deepEqual(cardModel(states, 5, providers, prefs).groups.map((m) => [m.name, m.balance]), [
    ["DeepSeek", "10 CNY"], ["DeepSeek · 工作", "20 CNY"], ["DeepSeek · 测试", "30 CNY"],
  ]);
  const after = withApiAccounts(PROVIDERS, removeApiAccount(config, sandbox));
  assert.equal(focusModels({ app: "pi" }, after, states, 5, { prefs })[0].providerId, "deepseek");
});

test("any key can be pinned to the bar the same way an account is", () => {
  const work = "api-deepseek-work";
  const sandbox = "api-deepseek-sandbox";
  const config = { entries: {
    [work]: { vendor: "deepseek", name: "工作" },
    [sandbox]: { vendor: "deepseek", name: "测试" },
  }, defaults: { deepseek: sandbox } };
  const providers = withApiAccounts(PROVIDERS, config);
  const reading = (balance) => ({ report: deepseek.parse(JSON.stringify({ keySource: "saved", balances: [balance] }), 5) });
  const states = { [work]: reading("20 CNY"), [sandbox]: reading("30 CNY") };
  const onBar = (saved) => focusModels({ app: "pi" }, providers, states, 5, { prefs: effectivePrefs(saved) }).map((m) => m.providerId);
  assert.deepEqual(onBar({}), [sandbox]);
  assert.deepEqual(onBar({ alwaysShow: [work] }), [work, sandbox]);
  assert.deepEqual(onBar({ alwaysShow: [work], hidden: [sandbox] }), [work]);
  assert.equal(apiOnBar(effectivePrefs({}), sandbox, true), true);
  assert.equal(apiOnBar(effectivePrefs({}), work, false), false);
  assert.equal(apiOnBar(toggleApiOnBar(effectivePrefs({}), work, false), work, false), true);
  assert.equal(apiOnBar(toggleApiOnBar(effectivePrefs({}), sandbox, true), sandbox, true), false);
});

test("a second key never borrows the vendor's legacy or environment credential", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "api-key-isolation-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const dir = await prepareProviderKeys(dataDir);
  await writeFile(join(dir, "deepseek.key"), "legacy-test");
  const credentialId = "api-deepseek-work";
  const env = { DEEPSEEK_API_KEY: "env-test" };
  const calls = [];
  const request = async (_url, { headers }) => {
    calls.push(headers.Authorization);
    return { ok: true, json: async () => ({ balance_infos: [{ currency: "CNY", total_balance: "2" }] }) };
  };
  assert.equal(await readProviderBalance({ id: "deepseek", credentialId, dataDir, env, request }), null);
  assert.equal(await readProviderBalance({ id: "openrouter", credentialId, dataDir, env, request }), null);
  assert.deepEqual(calls, []);
  await writeFile(join(dir, `${credentialId}.key`), "work-test");
  assert.equal((await readProviderBalance({ id: "deepseek", credentialId, dataDir, env, request })).keySource, "saved");
  assert.deepEqual(calls, ["Bearer work-test"]);
});

test("OpenRouter distinguishes account credits from an inference key budget", async () => {
  const env = { OPENROUTER_API_KEY: "openrouter-test" };
  const calls = [];
  const result = await readProviderBalance({ id: "openrouter", dataDir: tmpdir(), env, request: async (url, opts) => {
    calls.push([url, opts.headers.Authorization]);
    return url.endsWith("/credits") ? { ok: false, status: 403 } : {
      ok: true, json: async () => ({ data: { limit_remaining: 0, usage: 3 } }),
    };
  } });
  assert.deepEqual(calls.map(([url]) => url), ["https://openrouter.ai/api/v1/credits", "https://openrouter.ai/api/v1/key"]);
  assert.ok(calls.every(([, auth]) => auth === "Bearer openrouter-test"));
  assert.deepEqual(result, { keySource: "environment", balances: ["0.00 USD"], valueLabel: "quotaKeyBudget" });
});

test("subscription replies produce used percentages and preserve the reported windows", async (t) => {
  const env = { MINIMAX_PLAN_API_KEY: "test-mm", ZHIPU_PLAN_API_KEY: "test-z", KIMI_PLAN_API_KEY: "test-k" };
  const start = Date.UTC(2026, 11, 7);
  const five = start + 18000000;
  const fixtures = [
    ["minimax-plan", "https://www.minimaxi.com/v1/token_plan/remains", "Bearer test-mm", {
      base_resp: { status_code: 0 }, model_remains: [{ model_name: "general", start_time: start, end_time: five,
        current_interval_total_count: 100, current_interval_usage_count: 25 }],
    }, 75],
    ["zhipu-plan", "https://open.bigmodel.cn/api/monitor/usage/quota/limit", "test-z", {
      success: true, data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 42, nextResetTime: five }] },
    }, 42],
    ["kimi-plan", "https://api.kimi.com/coding/v1/usages", "Bearer test-k", {
      usages: { limit_5h: { used_ratio: 0, reset_time: new Date(five).toISOString() } },
      limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", remaining: "80" } }],
    }, 20],
  ];
  const dataDir = await mkdtemp(join(tmpdir(), "provider-plans-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  for (const [id, endpoint, auth, body, percent] of fixtures) {
    let sent;
    const result = await readProviderBalance({ id, dataDir, env, request: async (url, opts) => {
      sent = [url, opts.headers.Authorization];
      return { ok: true, json: async () => body };
    } });
    assert.deepEqual(sent, [endpoint, auth]);
    assert.equal(result.windows[0].percent, percent);
    assert.equal(result.windows[0].resetsAt, five / 1000);
    assert.equal(result.windows[0].short, "5h");
  }
});

test("Agent subscriptions, API subscriptions and model balances keep distinct display and credential rules", () => {
  const claude = PROVIDERS.find((p) => p.id === "claude");
  const subscription = { id: "example-plan", name: "Example Plan", quotaGroup: QUOTA_GROUP.API_PLAN };
  const model = deepseek.parse(JSON.stringify({ keySource: "saved", balances: ["3.00 USD"] }), 5);
  const plan = {
    status: "ok", observedAt: 5, keySource: "saved",
    windows: [{ id: "five", short: "5h", long: "Five hours", percent: 30, durationSec: 18000 }],
  };
  const providers = [claude, subscription, deepseek];
  const states = { deepseek: { report: model }, [subscription.id]: { report: plan } };
  const prefs = effectivePrefs();
  const sections = quotaSections(cardModel(states, 5, providers, prefs).groups);
  assert.deepEqual(sections.map(({ label, cards }) => [label, cards.map((card) => card.providerId)]), [
    ["quotaAgentSubscriptions", ["claude"]],
    ["quotaApi", ["deepseek", subscription.id]],
  ]);
  assert.equal(sections[1].cards[0].balance, "3.00 USD");
  assert.equal(sections[1].cards[1].rows[0].percent, "30%");
  assert.deepEqual(focusModels({ app: "claude-code" }, providers, states, 5, { prefs }).map((m) => m.providerId), ["claude", subscription.id, "deepseek"]);
  assert.deepEqual(focusModels({ app: "pi" }, providers, states, 5, { prefs }).map((m) => m.providerId), [subscription.id, "deepseek"]);
  assert.deepEqual(quotaSections(cardModel({}, 5, providers, prefs).groups).map((sec) => sec.label), ["quotaAgentSubscriptions"]);
});

test("the order set in Settings drives the popover, the dashboard and the bar alike", () => {
  const claude = PROVIDERS.find((p) => p.id === "claude");
  const subscription = { id: "example-plan", name: "Example Plan", quotaGroup: QUOTA_GROUP.API_PLAN };
  const model = deepseek.parse(JSON.stringify({ keySource: "saved", balances: ["3.00 USD"] }), 5);
  const plan = {
    status: "ok", observedAt: 5, keySource: "saved",
    windows: [{ id: "five", short: "5h", long: "Five hours", percent: 30, durationSec: 18000 }],
  };
  const providers = [claude, subscription, deepseek];
  const states = { deepseek: { report: model }, [subscription.id]: { report: plan } };
  const prefs = effectivePrefs({ order: [subscription.id, "deepseek"], sectionOrder: ["api", "agents"] });
  const sections = quotaSections(cardModel(states, 5, providers, prefs).groups, prefs);
  assert.deepEqual(sections.map(({ label, cards }) => [label, cards.map((card) => card.providerId)]), [
    ["quotaApi", [subscription.id, "deepseek"]],
    ["quotaAgentSubscriptions", ["claude"]],
  ]);
  assert.deepEqual(focusModels({ app: "claude-code" }, providers, states, 5, { prefs }).map((m) => m.providerId), [subscription.id, "deepseek", "claude"]);
});
