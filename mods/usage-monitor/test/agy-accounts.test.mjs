import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  absorbLiveCredential,
  bucketsFromCcSwitchQuota,
  decodeJwtClaims,
  decodeKeychainValue,
  encodeBareCredential,
  encodeBase64Credential,
  identifyCredential,
  importCurrentAccount,
  importFromCcSwitchReadOnly,
  isLoggedOutMetadata,
  listAccounts,
  removeAccount,
  switchAccount,
} from "../helpers/agy-accounts.mjs";
import agy, { optimisticSwitchAgyState } from "../limits/providers/agy.js";
import { PROVIDERS } from "../limits/providers/index.js";
import { cardModel, compactAccountLabel, hasMultiAccountSwitcher } from "../limits/lib/view.js";
import { accountCardHeight, buildFlyoutAccounts, compactLivePlanLimits, flyoutBottomMargin, flyoutCardHeight, matchPlanAccount, subscriptionWeeks, summarizePlanAccounts } from "../limits/lib/account-cycle.js";
import { effectivePrefs, toggleWindow } from "../limits/lib/prefs.js";
import { focusModel } from "../limits/lib/focus.js";
import { settingsRows } from "../limits/lib/settings.js";
import { NOW } from "./_util.js";

function fakeJwt(claims) {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `eyJhbGciOiJSUzI1NiJ9.${payload}.sig`;
}

function makeStubKeychain(initial = null) {
  let raw = initial;
  return {
    supported: true,
    async read() { return raw; },
    async write(v) { raw = v; },
    get current() { return raw; },
  };
}

test("keychain codec round-trips go-keyring-base64 and slims oversized Windows id_token", () => {
  const cred = {
    token: { access_token: "at", refresh_token: "rt-1" },
    auth_method: "consumer",
    id_token: fakeJwt({ sub: "sub-1", email: "alice@example.com", name: "Alice" }),
  };
  const b64 = encodeBase64Credential(cred);
  assert.ok(b64.startsWith("go-keyring-base64:"));
  assert.deepEqual(decodeKeychainValue(b64), cred);

  const bigCred = {
    token: { refresh_token: "rt-big" },
    id_token: fakeJwt({ sub: "sub-big", email: "big@example.com", pad: "x".repeat(3000) }),
  };
  const slim = decodeKeychainValue(encodeBareCredential(bigCred));
  assert.equal(slim.id_token, undefined);
  assert.equal(slim.id_token_email, "big@example.com");
  assert.equal(slim.token.refresh_token, "rt-big");
});

test("identity & logged-out metadata detection match agy 1.5 semantics", () => {
  assert.equal(isLoggedOutMetadata({ writer_id: "w", auth_method: "consumer" }), true);
  assert.equal(isLoggedOutMetadata({ token: {}, auth_method: "consumer" }), true);
  assert.equal(isLoggedOutMetadata({ token: { refresh_token: "r" } }), false);
  assert.equal(isLoggedOutMetadata({ token: { access_token: "a" } }), false);

  const claims = decodeJwtClaims(fakeJwt({ sub: "12345", email: "a@example.com", name: "A" }));
  assert.deepEqual(claims, { sub: "12345", email: "a@example.com", name: "A" });

  const store = {
    accounts: {
      "12345": {
        id: "12345",
        email: "a@example.com",
        name: "A",
        credential: { token: { refresh_token: "rt-old" }, id_token_email: "a@example.com" },
      },
    },
    dismissed: [],
    dismissedEmails: {},
  };
  // Matches existing sub by email when id_token is omitted by agy 1.5.
  const matched = identifyCredential(store, { token: { refresh_token: "rt-new" }, id_token_email: "A@Example.com" });
  assert.equal(matched.sub, "12345");
  assert.equal(matched.name, "A");
});

test("store sync imports CC Switch read-only, switches keychain safely, syncs desktop fallback, and respects removals", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "herdr-agy-test-"));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const desktopDir = path.join(root, "desktop");
  try {
    await mkdir(path.join(homeDir, ".cc-switch"), { recursive: true });
    await mkdir(path.join(homeDir, ".gemini"), { recursive: true });
    await mkdir(desktopDir, { recursive: true });

    const credAlice = {
      token: { access_token: "a-tok", refresh_token: "rt-alice" },
      auth_method: "consumer",
      id_token_email: "alice@example.com",
    };
    const credBob = {
      token: { access_token: "b-tok", refresh_token: "rt-bob" },
      auth_method: "consumer",
      id_token_email: "bob@example.com",
    };

    // Seed CC Switch store with Bob + last_quota.
    await writeFile(path.join(homeDir, ".cc-switch", "agy_accounts.json"), JSON.stringify({
      version: 1,
      accounts: {
        "sub-bob": {
          sub: "sub-bob",
          email: "bob@example.com",
          name: "Bob",
          credential: credBob,
          authenticated_at: 1700000000,
          last_quota: {
            success: true,
            queriedAt: 1700001000000,
            tiers: [
              { name: "agy_gemini_five_hour", utilization: 25, resetsAt: "2026-12-10T15:00:00Z" },
              { name: "agy_gemini_weekly", utilization: 80, resetsAt: "2026-12-15T15:00:00Z" },
            ],
          },
        },
      },
    }));

    // Seed existing desktop fallback token & scope file.
    const fallbackPath = path.join(homeDir, ".gemini", "jetski-standalone-oauth-token");
    const scopePath = path.join(desktopDir, "credential-user-scope");
    await writeFile(fallbackPath, JSON.stringify(credAlice));
    await writeFile(scopePath, "cached-scope");

    const keychain = makeStubKeychain(encodeBase64Credential(credAlice));
    const listed = await listAccounts(dataDir, homeDir, { keychain });
    assert.equal(listed.ok, true);
    assert.equal(listed.accounts.length, 2);
    assert.equal(listed.activeAccountId, "email:alice@example.com");
    assert.deepEqual(listed.accounts.map((a) => [a.email, a.active]), [
      ["bob@example.com", false],
      ["alice@example.com", true],
    ]);

    // Switch to Bob: keychain updates, fallback syncs, desktop scope clears, Alice stays saved.
    const switched = await switchAccount(dataDir, homeDir, "sub-bob", {
      keychain,
      platform: "darwin",
      desktopDir,
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.activeAccountId, "sub-bob");
    assert.equal(decodeKeychainValue(keychain.current).token.refresh_token, "rt-bob");
    assert.equal(JSON.parse(await readFile(fallbackPath, "utf8")).token.refresh_token, "rt-bob");
    await assert.rejects(() => readFile(scopePath, "utf8"));

    // Remove Alice: suppressed from re-importing, keychain untouched (still Bob).
    const afterRemove = await removeAccount(dataDir, homeDir, "email:alice@example.com", { keychain });
    assert.equal(afterRemove.ok, true);
    assert.deepEqual(afterRemove.accounts.map((a) => a.email), ["bob@example.com"]);
    assert.equal(decodeKeychainValue(keychain.current).token.refresh_token, "rt-bob");

    // Remove Bob while Bob is active in keychain: shows as uncollectedLogin, can be re-imported explicitly.
    const afterRemoveBob = await removeAccount(dataDir, homeDir, "sub-bob", { keychain });
    assert.equal(afterRemoveBob.accounts.length, 0);
    assert.equal(afterRemoveBob.uncollectedLogin, "bob@example.com");

    const reimported = await importCurrentAccount(dataDir, homeDir, { keychain });
    assert.equal(reimported.ok, true);
    assert.equal(reimported.accounts.length, 1);
    assert.equal(reimported.accounts[0].email, "bob@example.com");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("multi-account agy.parse, cardModel, settingsRows, focusModel, and optimisticSwitchAgyState", () => {
  const later = new Date((NOW + 4 * 3600) * 1000).toISOString();
  const payload = JSON.stringify({
    multiAccount: true,
    activeAccountId: "email:a@example.com",
    canSwitch: true,
    accounts: [
      {
        id: "email:a@example.com",
        email: "a@example.com",
        label: "a@example.com",
        active: true,
        status: "ok",
        cached: false,
        observedAt: NOW - 60,
        buckets: [
          { id: "gemini-5h", remaining_fraction: 0.2, reset_time: later },
          { id: "gemini-weekly", remaining_fraction: 0.8, reset_time: later },
          { id: "3p-5h", remaining_fraction: 0.9, reset_time: later },
        ],
      },
      {
        id: "sub-b",
        email: "b@example.com",
        label: "b@example.com",
        active: false,
        status: "ok",
        cached: true,
        observedAt: NOW - 1800,
        buckets: [
          { id: "gemini-5h", remaining_fraction: 1, reset_time: later },
          { id: "gemini-weekly", remaining_fraction: 0.05, reset_time: later },
        ],
      },
    ],
  });

  const report = agy.parse(payload, NOW);
  assert.equal(report.status, "ok");
  assert.equal(report.activeAccountId, "email:a@example.com");
  assert.equal(report.activeAccountLabel, "a@example.com");
  assert.equal(report.canSwitch, true);
  assert.equal(report.accounts.length, 2);
  // Headline windows track active account.
  assert.deepEqual(report.windows.map((w) => [w.id, w.percent]), [
    ["gemini-5h", 80],
    ["gemini-weekly", 20],
    ["3p-5h", 10],
  ]);

  const gone = { report: null, lastGood: null, installed: false };
  const st = {
    claude: gone, codex: gone,
    agy: { report, lastGood: report, installed: true },
  };
  const prefs = { ...effectivePrefs(null, undefined), showRemaining: true };
  const card = cardModel(st, NOW, PROVIDERS, prefs).groups.find((g) => g.providerId === "agy");
  assert.equal(card.accounts.length, 2);
  assert.equal(card.accounts[0].active, true);
  assert.deepEqual(card.accounts[0].rows.map((r) => [r.long, r.percent]), [["5-hour", "20%"], ["Weekly", "80%"]]);
  assert.equal(card.accounts[1].active, false);
  assert.equal(card.accounts[1].cached, true);
  assert.equal(card.accounts[1].dim, true);
  assert.deepEqual(card.accounts[1].rows.map((r) => [r.long, r.percent]), [["5-hour", "100%"], ["Weekly", "5%"]]);

  // Window toggles apply across accounts.
  const withOthers = toggleWindow(prefs, "agy", "3p-5h", true);
  const cardAll = cardModel(st, NOW, PROVIDERS, withOthers).groups.find((g) => g.providerId === "agy");
  assert.equal(cardAll.accounts[0].rows.length, 3);

  // Settings row discovers all window ids.
  const row = settingsRows(prefs, st, PROVIDERS).find((r) => r.provider.id === "agy");
  assert.deepEqual(row.windows.map((w) => w.id), ["gemini-5h", "gemini-weekly", "3p-5h"]);

  // Focus bar carries active account label for tooltip.
  const fm = focusModel({ app: "antigravity" }, PROVIDERS, report, NOW, { remaining: true, prefs });
  assert.equal(fm.accountLabel, "a@example.com");

  // Optimistic switch immediately flips active flags and headline windows.
  const switchedState = optimisticSwitchAgyState(st.agy, "sub-b");
  assert.equal(switchedState.report.activeAccountId, "sub-b");
  assert.equal(switchedState.report.activeAccountLabel, "b@example.com");
  assert.deepEqual(switchedState.report.accounts.map((a) => [a.id, a.active]), [
    ["email:a@example.com", false],
    ["sub-b", true],
  ]);
  assert.deepEqual(switchedState.report.windows.map((w) => [w.id, w.percent]), [
    ["gemini-5h", 0],
    ["gemini-weekly", 95],
  ]);
});

test("bucketsFromCcSwitchQuota maps CC Switch tiers and skips unknown tiers", () => {
  const parsed = bucketsFromCcSwitchQuota({
    success: true,
    queriedAt: 1796889660581,
    tiers: [
      { name: "agy_gemini_five_hour", utilization: 40, resetsAt: "2026-12-10T10:00:00Z" },
      { name: "agy_gemini_argon_weekly", utilization: 10, resetsAt: "2026-12-17T10:00:00Z" },
      { name: "unknown_tier", utilization: 50 },
    ],
  });
  assert.equal(parsed.observedAt, 1796889660);
  assert.equal(parsed.buckets.length, 2);
  assert.equal(parsed.buckets[0].id, "gemini-5h");
  assert.ok(Math.abs(parsed.buckets[0].remaining_fraction - 0.6) < 1e-6);
  assert.equal(parsed.buckets[1].id, "gemini-argon-wtu-weekly");
});

test("compactAccountLabel & hasMultiAccountSwitcher distinguish single vs multi-account cleanly", () => {
  const singleActive = { accounts: [{ id: "1", label: "wjw6400@gmail.com", active: true }] };
  const singleSignedOut = { accounts: [{ id: "1", label: "wjw6400@gmail.com", active: false }] };
  const multi = {
    accounts: [
      { id: "1", label: "wjw6400@gmail.com", active: true },
      { id: "2", label: "wjw6500@gmail.com", active: false },
    ],
  };
  assert.equal(hasMultiAccountSwitcher({}), false);
  assert.equal(hasMultiAccountSwitcher(singleActive), false);
  assert.equal(hasMultiAccountSwitcher(singleSignedOut), true);
  assert.equal(hasMultiAccountSwitcher(multi), true);

  assert.equal(compactAccountLabel(multi.accounts[0], multi.accounts), "wjw6400");
  const colliding = [
    { id: "1", label: "alex@gmail.com", active: true },
    { id: "2", label: "alex@work.com", active: false },
  ];
  assert.equal(compactAccountLabel(colliding[0], colliding), "alex@gmail.com");
});

test("absorbLiveCredential updates refreshed token without duplicating account", () => {
  const store = { accounts: {}, dismissed: [], dismissedEmails: {} };
  const c1 = { token: { access_token: "a1", refresh_token: "rt-1" }, id_token_email: "u@example.com" };
  const c2 = { token: { access_token: "a2", refresh_token: "rt-1" }, id_token_email: "u@example.com" };
  const r1 = absorbLiveCredential(store, c1);
  assert.equal(r1.changed, true);
  assert.equal(Object.keys(store.accounts).length, 1);
  const r2 = absorbLiveCredential(store, c2);
  assert.equal(r2.id, r1.id);
  assert.equal(r2.changed, true);
  assert.equal(Object.keys(store.accounts).length, 1);
  assert.equal(store.accounts[r1.id].credential.token.access_token, "a2");
});

test("summarizePlanAccounts, matchPlanAccount, and buildFlyoutAccounts wire per-model totals & active-first order", () => {
  const planUsage = {
    accounts: [
      {
        id: "claude:koosso@proton.me",
        harness: "claude",
        email: "koosso@proton.me",
        accountLabel: "koosso",
        plan: "pro",
        defaultPool: "main",
        pools: {
          main: {
            windows7d: [{
              isCurrent: true,
              startMs: 1_700_000_000_000,
              endMs: 1_700_604_800_000,
              actual: { tokens: 250_000, nonCacheTokens: 20_000 },
              models: [
                { model: "claude-opus-5-5", effort: "high", tokens: 200_000, nonCacheTokens: 16_000 },
                { model: "claude-opus-5-5", effort: "medium", tokens: 50_000, nonCacheTokens: 4_000 },
              ],
            }],
          },
        },
      },
      {
        id: "agy:wjw6400@gmail.com",
        harness: "antigravity",
        email: "wjw6400@gmail.com",
        accountLabel: "wjw6400",
        defaultPool: "main",
        pools: {
          main: {
            windows7d: [{
              isCurrent: true,
              startMs: 1_700_000_000_000,
              endMs: 1_700_604_800_000,
              actual: { tokens: 200_000_000, nonCacheTokens: 8_000_000 },
              models: [
                { model: "gemini-4-neon", effort: "xhigh", tokens: 130_000_000, nonCacheTokens: 5_200_000 },
                { model: "gemini-4-neon", effort: "high", tokens: 69_000_000, nonCacheTokens: 2_700_000 },
                { model: "gemini-4-hydrogen", effort: "low", tokens: 1_000_000, nonCacheTokens: 100_000 },
              ],
            }],
          },
        },
      },
    ],
  };

  const summaries = summarizePlanAccounts(planUsage);
  assert.equal(summaries.length, 2);
  // Models with multiple thinking efforts are merged into one row per model.
  assert.deepEqual(summaries[0].cycle.models, [
    { model: "claude-opus-5-5", tokens: 250_000, nonCacheTokens: 20_000 },
  ]);
  assert.deepEqual(summaries[1].cycle.models, [
    { model: "gemini-4-neon", tokens: 199_000_000, nonCacheTokens: 7_900_000 },
    { model: "gemini-4-hydrogen", tokens: 1_000_000, nonCacheTokens: 100_000 },
  ]);

  // Multi-account AGY puts active account first and attaches matching cycle summary.
  const agyGroup = {
    providerId: "agy",
    name: "Antigravity",
    kind: "limits",
    rows: [],
    accounts: [
      { id: "sub-b", email: "wjw6500@gmail.com", label: "wjw6500@gmail.com", active: false, canSwitch: true, rows: [] },
      { id: "email:wjw6400@gmail.com", email: "wjw6400@gmail.com", label: "wjw6400@gmail.com", active: true, canSwitch: true, rows: [] },
    ],
  };
  const multiFlyout = buildFlyoutAccounts(agyGroup, summaries);
  assert.equal(multiFlyout.mode, "multi");
  assert.deepEqual(multiFlyout.accounts.map((a) => [a.email, a.active]), [
    ["wjw6400@gmail.com", true],
    ["wjw6500@gmail.com", false],
  ]);
  assert.equal(multiFlyout.accounts[0].plan?.id, "agy:wjw6400@gmail.com");
  assert.equal(multiFlyout.accounts[1].plan, null);

  // Single-account Claude with cycle data produces a 1-card flyout.
  const claudeGroup = { providerId: "claude", name: "Claude Code", kind: "limits", rows: [], status: "updated just now" };
  const singleFlyout = buildFlyoutAccounts(claudeGroup, summaries);
  assert.equal(singleFlyout.mode, "single");
  assert.equal(singleFlyout.accounts.length, 1);
  assert.equal(singleFlyout.accounts[0].label, "koosso@proton.me");
  assert.equal(singleFlyout.accounts[0].plan?.cycle?.tokens, 250_000);

  // Balance / spend / unmatched single-account providers produce no flyout.
  assert.equal(buildFlyoutAccounts({ providerId: "deepseek", kind: "balance" }, summaries), null);
  assert.equal(buildFlyoutAccounts({ providerId: "codex", kind: "limits", rows: [] }, summaries), null);
  assert.equal(matchPlanAccount(summaries, "agy", { email: "WJW6400@GMAIL.COM" })?.id, "agy:wjw6400@gmail.com");

  // compactLivePlanLimits strips non-plan providers and keeps multi-account windows.
  const compacted = compactLivePlanLimits({
    deepseek: { report: { status: "ok", balance: "$10" } },
    agy: {
      report: {
        status: "ok",
        observedAt: 100,
        accounts: [{ id: "a", email: "wjw6400@gmail.com", status: "ok", windows: [{ id: "gemini-weekly", percent: 50, resetsAt: 200, durationSec: 604800 }] }],
      },
    },
  });
  assert.deepEqual(Object.keys(compacted), ["agy"]);
  assert.equal(compacted.agy.report.accounts[0].windows[0].percent, 50);

  // flyoutBottomMargin aligns single cards to exact row bounds and keeps multi stacks inside bottom edge.
  assert.equal(flyoutBottomMargin({ top: 260, height: 86 }, 86, 1, 500), 154); // 500 - (260 + 86)
  assert.equal(flyoutBottomMargin({ top: 260, height: 86 }, 86, 2, 500), 60);  // extends down: 500 - (260 + 180)
  assert.equal(flyoutBottomMargin({ top: 360, height: 86 }, 86, 2, 500), 54);  // bottom slot extends up: 500 - (360 + 86)
  assert.equal(flyoutBottomMargin({ top: 360, height: 86 }, 86, 6, 500), 0);   // clamps to bottom edge (mb = 0)
});

test("plan account summaries carry all-time figures, preferring pool cycleStats", () => {
  const win = (startMs, tokens, nonCacheTokens, isCurrent = false) => ({
    isCurrent, startMs, endMs: startMs + 604_800_000, actual: { tokens, nonCacheTokens }, models: [],
  });
  const planUsage = {
    accounts: [
      {
        id: "claude:a@x.io", harness: "claude", defaultPool: "main",
        pools: { main: {
          total7dCount: 9,
          cycleStats: { cycles: 9, tokens: 900, nonCacheTokens: 90, peakTokens: 300, peakNonCacheTokens: 30, sinceMs: 5 },
          windows7d: [win(20, 100, 10, true)],
        } },
      },
      {
        // Older cached plan usage without cycleStats: derive from visible cycles.
        id: "agy:b@x.io", harness: "antigravity", defaultPool: "main",
        pools: { main: { total7dCount: 4, windows7d: [win(30, 50, 5, true), win(10, 200, 8)] } },
      },
    ],
  };
  const [a, b] = summarizePlanAccounts(planUsage);
  assert.deepEqual(a.lifetime, { cycles: 9, tokens: 900, nonCacheTokens: 90, peakTokens: 300, peakNonCacheTokens: 30, sinceMs: 5 });
  assert.deepEqual(b.lifetime, { cycles: 4, tokens: 250, nonCacheTokens: 13, peakTokens: 200, peakNonCacheTokens: 8, sinceMs: 10 });
  assert.equal(summarizePlanAccounts({ accounts: [{ id: "c", harness: "codex", pools: {} }] })[0].lifetime, null);
});

test("flyout cards keep the provider row's height, growing only for extra quota lines", () => {
  assert.equal(accountCardHeight(0), accountCardHeight(2));
  assert.ok(accountCardHeight(4) > accountCardHeight(2));
  const flyout = { accounts: [{ rows: [{}, {}] }, { rows: [{}, {}] }] };
  assert.equal(flyoutCardHeight(flyout, 86), 86);
  const tall = { accounts: [{ rows: [{}] }, { rows: [{}, {}, {}, {}, {}, {}] }] };
  assert.equal(flyoutCardHeight(tall, 40), accountCardHeight(6));
});

test("switching accounts keeps the flyout cards in place", () => {
  const group = (activeEmail) => ({
    providerId: "agy", kind: "limits", rows: [],
    accounts: ["b@x.io", "a@x.io", "c@x.io"].map((email) => ({
      id: email, email, label: email, active: email === activeEmail, canSwitch: true, rows: [],
    })),
  });
  const order = (g) => buildFlyoutAccounts(g, []).accounts.map((a) => a.email);
  assert.deepEqual(order(group("c@x.io")), ["a@x.io", "b@x.io", "c@x.io"]);
  assert.deepEqual(order(group("a@x.io")), ["a@x.io", "b@x.io", "c@x.io"]);
});

test("subscriptionWeeks is the real time since the first cycle, not the cycle count", () => {
  const DAY = 24 * 3600 * 1000;
  const since = Date.UTC(2026, 9, 29);
  assert.equal(subscriptionWeeks(since, since + 43 * DAY), 6.1, "43 days, though it spans 7 cycles");
  assert.equal(subscriptionWeeks(since, since + 14 * DAY), 2, "whole weeks drop the .0");
  assert.equal(subscriptionWeeks(since, since + 2 * 3600 * 1000), 0.1, "a fresh plan still shows a length");
  assert.equal(subscriptionWeeks(since, since + 100 * DAY), 14, "whole weeks from 10 on");
  assert.equal(subscriptionWeeks(null, since), null);
  assert.equal(subscriptionWeeks(since, since - DAY), null, "a start in the future is no reading");
});
