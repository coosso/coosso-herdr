import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { rowsFromLedger } from "../ledger/query.mjs";
import { canonicalProject, deriveProjects, projectDetail, projectKey, projectList } from "../stats/projects.js";

function row(overrides = {}) {
  return {
    day: "2026-12-07",
    session: "claude:a",
    harness: "claude",
    provider: "anthropic",
    model: "sonnet",
    machine: null,
    project: "/work/app",
    tokens: { input: 10, output: 5, cacheRead: 80, cacheWrite: 5, reasoning: 0, total: 100 },
    messages: 2,
    cost: 0.25,
    busyMs: 60_000,
    firstMs: 1_000,
    lastMs: 61_000,
    ...overrides,
  };
}

describe("projects", () => {
  it("names a project by its canonical checkout root across machines, worktrees, and inner subdirs", () => {
    assert.equal(projectKey("/Users/me/work/App"), "app");
    assert.equal(projectKey("D:\\work\\app"), "app");
    assert.equal(projectKey("unknown"), null);
    assert.equal(projectKey(""), null);

    // Worktrees, venvs, and inner code directories roll up into their enclosing project.
    const wt = canonicalProject("/Users/coosso/Workspace/github/coosso-herdr/.claude/worktrees/usage-poll-gating/mods/usage-monitor");
    assert.equal(wt.key, "coosso-herdr");
    assert.equal(wt.name, "coosso-herdr");
    assert.equal(wt.subpath, ".claude/worktrees/usage-poll-gating/mods/usage-monitor");

    const mods = canonicalProject("/Users/coosso/Workspace/github/coosso-herdr/mods/usage-monitor");
    assert.equal(mods.key, "coosso-herdr");
    assert.equal(mods.subpath, "mods/usage-monitor");

    const venv = canonicalProject("/Users/coosso/Workspace/bmcbot/bmcbot-harness/.venv/lib/python3.14/site-packages/livekit/agents");
    assert.equal(venv.key, "bmcbot-harness");
    assert.match(venv.subpath, /^\.venv\//);

    const tauri = canonicalProject("/Users/coosso/Workspace/github/KuroCat/src-tauri/src");
    assert.equal(tauri.key, "kurocat");
    assert.equal(tauri.name, "KuroCat");
    assert.equal(tauri.subpath, "src-tauri/src");

    // Workspace root itself stays intact while nested repos keep their own names.
    assert.equal(projectKey("/Users/coosso/Workspace/github"), "github");
    assert.equal(projectKey("/Users/coosso/Workspace/embodied"), "embodied");
    assert.equal(projectKey("/Users/coosso/Workspace/embodied/embodied-agents"), "embodied-agents");
    assert.equal(projectKey("/Users/coosso/Workspace/embodied/embodied-agents/packages/harness/src/harness/protocol"), "embodied-agents");

    // Home directories and Codex scratch folders collapse cleanly across OSes.
    assert.equal(projectKey("/Users/coosso"), "~");
    assert.equal(projectKey("C:\\Users\\jiawei"), "~");
    assert.equal(projectKey("/Users/coosso/Documents/Codex/2026-11-11/new-chat"), "codex-chats");
    assert.equal(projectKey("C:\\Users\\jiawei\\Documents\\Codex\\2026-11-26\\new-chat"), "codex-chats");
  });

  it("ranks projects by turns and lists their agents by use", () => {
    const { list, unknownRequests } = projectList([
      row({ messages: 2 }),
      row({ session: "codex:b", harness: "codex", messages: 5, project: "D:\\work\\app" }),
      row({ session: "claude:c", project: "/work/site", messages: 3 }),
      row({ session: "claude:d", project: "unknown", messages: 4 }),
    ]);
    assert.deepEqual(list.map((project) => [project.name, project.requests, project.sessions]), [["app", 7, 2], ["site", 3, 1]]);
    assert.deepEqual(list[0].agents, ["codex", "claude"]);
    assert.deepEqual(list[0].paths, ["D:\\work\\app", "/work/app"]);
    assert.equal(list[0].busyMs, 120_000);
    assert.equal(unknownRequests, 4);
  });

  it("leaves cache out of the token count when asked", () => {
    const { list } = projectList([row()], false);
    assert.equal(list[0].tokens, 15);
  });

  it("opens one project with its agents, models, subpaths, and newest sessions", () => {
    const detail = projectDetail([
      row({ session: "claude:a", model: "sonnet", messages: 2, firstMs: 1_000, lastMs: 5_000, project: "/work/app" }),
      row({ session: "claude:a", model: "opus", messages: 1, firstMs: 6_000, lastMs: 9_000, project: "/work/app/src/core" }),
      row({ session: "codex:b", harness: "codex", model: "gpt", messages: 4, firstMs: 20_000, lastMs: 30_000, project: "/work/app" }),
      row({ session: "claude:x", project: "/other", messages: 9 }),
    ], "app");
    assert.equal(detail.requests, 7);
    assert.equal(detail.sessions, 2);
    assert.deepEqual(detail.agents.map((agent) => [agent.name, agent.requests]), [["codex", 4], ["claude", 3]]);
    assert.deepEqual(detail.models.map((model) => model.name), ["gpt", "sonnet", "opus"]);
    assert.deepEqual(detail.subpaths.map((sp) => sp.name), ["__root__", "src/core"]);
    assert.deepEqual(detail.sessionList.map((session) => session.id), ["codex:b", "claude:a"]);
    const claude = detail.sessionList[1];
    assert.equal(claude.model, "sonnet");
    assert.equal(claude.otherModels, 1);
    assert.equal(claude.requests, 3);
    assert.equal(claude.firstMs, 1_000);
    assert.equal(claude.lastMs, 9_000);
    assert.equal(projectDetail([row()], "missing"), null);
  });

  it("supports metric ranking, agent filtering, adaptive trend series, and keeps the chosen project open", () => {
    const rows = [
      row({
        session: "claude:a",
        harness: "claude",
        project: "/work/app",
        tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 150 },
        cost: 0.1,
        messages: 9,
      }),
      row({
        session: "codex:z",
        harness: "codex",
        project: "/work/site",
        day: "2026-11-25",
        tokens: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 60 },
        cost: 5.5,
        messages: 1,
      }),
    ];
    const all = deriveProjects(rows, { today: "2026-12-07", period: "all", selected: "site" });
    assert.equal(all.selected, "site");
    assert.equal(all.detail.requests, 1);
    assert.equal(all.series.granularity, "day");
    assert.ok(all.series.windowTotal > 0);

    const byCost = deriveProjects(rows, { today: "2026-12-07", period: "all", metric: "cost" });
    assert.equal(byCost.list[0].key, "site");
    assert.equal(byCost.selected, "site");

    const codexOnly = deriveProjects(rows, { today: "2026-12-07", period: "all", agent: "codex" });
    assert.equal(codexOnly.count, 1);
    assert.equal(codexOnly.list[0].key, "site");
    assert.equal(codexOnly.agentOptions.length, 2);

    const week = deriveProjects(rows, { today: "2026-12-07", period: "week", selected: "site" });
    assert.equal(week.selected, "app");
    assert.equal(week.count, 1);

    const rollup = deriveProjects([row({ session: "claude:rollup-2026-12-07" })], { today: "2026-12-07" });
    assert.equal(rollup.count, 0);
    assert.equal(rollup.summary.rollupTokens, 100);
    assert.equal(deriveProjects(rows, { today: null }), null);
  });
});

describe("ledger rows", () => {
  it("count time between a session's requests up to a 10-minute gap, including hourly slots", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE machines (machine_id TEXT, display_name TEXT, platform TEXT, is_local INTEGER, last_seen_ms INTEGER, hidden INTEGER);
      CREATE TABLE usage_events (machine_id TEXT, ts_ms INTEGER, harness TEXT, provider TEXT, model TEXT, session_id TEXT, project TEXT,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, cost_usd REAL, active_ms INTEGER);
      CREATE TABLE usage_rollups (machine_id TEXT, date TEXT, harness TEXT, provider TEXT, model TEXT, request_count INTEGER,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, cost_usd REAL);`);
    const base = new Date(2026, 11, 7, 10, 0, 0).getTime();
    const insert = db.prepare("INSERT INTO usage_events VALUES ('m1', ?, 'claude', 'anthropic', 'sonnet', 's1', '/work/app', 1, 1, 0, 0, 0, 0, 0)");
    // Inserted out of order: 0, +2 min, +5 min, then +40 min (idle gap), +41 min.
    for (const minutes of [5, 0, 2, 41, 40]) insert.run(base + minutes * 60_000);
    const [only] = rowsFromLedger(db);
    assert.equal(only.messages, 5);
    assert.equal(only.firstMs, base);
    assert.equal(only.lastMs, base + 41 * 60_000);
    assert.equal(only.busyMs, 6 * 60_000);
    assert.equal(only.hourly["10"].busyMs, 6 * 60_000);
  });
});
