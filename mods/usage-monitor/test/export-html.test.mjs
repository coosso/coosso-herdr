import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildDashboardHtml, normalizeMonoSvg } from "../stats/export-html.mjs";
import { run as runPresenter } from "../stats/presenter.mjs";
import { openLedger, ledgerPathForStore } from "../ledger/schema.mjs";

const MOD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sampleSnapshot() {
  return {
    version: 1,
    generatedAt: "2026-12-08T00:50:00.000Z",
    lastScanAt: "2026-12-08T00:50:00.000Z",
    config: { includeCache: true, weekStartsOn: 0, dayStartHour: 0, palette: "blue" },
    machines: [{ name: null }, { name: "MF-ThinkPad" }],
    rows: [
      {
        day: "2026-12-07",
        session: "codex:ses-1",
        harness: "codex",
        provider: "openai",
        model: "gpt-6.2-sol",
        machine: null,
        project: "/Users/dev/Workspace/alpha</script><img onerror=alert(1)>",
        tokens: { input: 1000, output: 500, cacheRead: 8000, cacheWrite: 200, reasoning: 100, total: 9700 },
        messages: 4,
        cost: 0.42,
        busyMs: 12000,
        firstMs: Date.parse("2026-12-07T10:00:00.000Z"),
        lastMs: Date.parse("2026-12-07T10:05:00.000Z"),
      },
      {
        day: "2026-12-08",
        session: "claude:ses-2",
        harness: "claude",
        provider: "anthropic",
        model: "claude-opus-5-5",
        machine: "MF-ThinkPad",
        project: "/Users/dev/Workspace/beta",
        tokens: { input: 2000, output: 1000, cacheRead: 10000, cacheWrite: 500, reasoning: 0, total: 13500 },
        messages: 6,
        cost: 1.25,
        busyMs: 25000,
        firstMs: Date.parse("2026-12-08T01:00:00.000Z"),
        lastMs: Date.parse("2026-12-08T01:10:00.000Z"),
      },
    ],
  };
}

test("normalizeMonoSvg converts hardcoded fills to currentColor while preserving fill=none", () => {
  const input = '<?xml version="1.0"?><svg width="24" height="24" fill="#191919" viewBox="0 0 24 24"><path fill="none" stroke="#fff" d="M0 0"/><circle fill="#000" r="3"/></svg>';
  const out = normalizeMonoSvg(input);
  assert.ok(out.startsWith("<svg"));
  assert.ok(!out.includes("#191919"));
  assert.ok(!out.includes("#fff"));
  assert.ok(!out.includes("#000"));
  assert.ok(out.includes('fill="none"'));
  assert.ok(out.includes('stroke="currentColor"'));
  assert.ok(out.includes('fill="currentColor"'));
  assert.ok(!out.includes('width="24"'));
});

test("buildDashboardHtml generates a self-contained XSS-safe interactive HTML bundle", async () => {
  const html = await buildDashboardHtml({
    snapshot: sampleSnapshot(),
    limits: {
      sections: [
        {
          label: "quotaGroupSubscriptions",
          cards: [
            {
              providerId: "claude",
              name: "Claude",
              icon: "icons/claude.svg",
              mono: false,
              plan: "Max",
              kind: "limits",
              status: "just now",
              rows: [{ id: "5h", long: "5-hour", fill: 0.32, tick: 0.4, level: "ok", percent: "32%", left: "3h 10m" }],
            },
          ],
        },
      ],
    },
    initial: { lang: "zh", dark: true, today: "2026-12-08" },
    exportedAt: "2026-12-08T00:50:00.000Z",
  }, { modDir: MOD_DIR });

  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(!/<script[^>]+src=/i.test(html), "no external scripts");
  assert.ok(!/<link[^>]+href=/i.test(html), "no external stylesheets");
  assert.ok(!html.includes("</script><img onerror=alert(1)>"), "escapes raw closing script tags inside JSON");

  const dataMatch = /<script id="um-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch, "contains inline JSON payload");
  const payload = JSON.parse(dataMatch[1]);
  assert.equal(payload.kind, "usage-monitor-static-export");
  assert.equal(payload.snapshot.rows.length, 2);
  assert.ok(payload.assets.mono["openai.svg"], "bundles vendor SVG logos");
  assert.equal(payload.limits.sections.length, 1);

  const scriptMatches = [...html.matchAll(/<script>\n([\s\S]*?)\n<\/script>/g)];
  assert.equal(scriptMatches.length, 2, "contains module bundle script and app script");

  // Execute the bundled analytics/chart/i18n modules inside a clean VM context.
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(scriptMatches[0][1], sandbox);
  assert.equal(typeof sandbox.window.__UM_REQUIRE, "function");

  const analytics = sandbox.window.__UM_REQUIRE("stats/analytics.js");
  const agents = sandbox.window.__UM_REQUIRE("stats/agents.js");
  const projects = sandbox.window.__UM_REQUIRE("stats/projects.js");
  const chart = sandbox.window.__UM_REQUIRE("shared/chart.js");
  const i18n = sandbox.window.__UM_REQUIRE("shared/i18n.js");

  const dash = analytics.deriveDashboard(payload.snapshot, { today: "2026-12-08" });
  assert.equal(dash.lifetime.total, 23200);
  const ag = agents.deriveAgents(payload.snapshot.rows, { today: "2026-12-08" });
  assert.equal(ag.list.length, 2);
  const pr = projects.deriveProjects(payload.snapshot.rows, { today: "2026-12-08" });
  assert.equal(pr.list.length, 2);
  assert.equal(chart.modelColorMap(["gpt-6.2-sol"]).get("gpt-6.2-sol"), "#aab0d2");
  assert.equal(i18n.tr("zh")("sectionAgents"), "Agent");

  // Verify the client app script parses cleanly without syntax errors.
  assert.doesNotThrow(() => new vm.Script(scriptMatches[1][1]));
});

test("presenter export-html CLI writes a valid standalone HTML report", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "um-export-html-"));
  try {
    const storePath = path.join(dir, "stats.json");
    const db = openLedger(ledgerPathForStore(storePath));
    db.prepare(`
      INSERT INTO machines (machine_id, display_name, platform, is_local, last_seen_ms)
      VALUES (?, ?, ?, ?, ?)
    `).run("local-m", "Local", "darwin", 1, Date.now());
    db.prepare(`
      INSERT INTO usage_events (
        event_id, machine_id, ts_ms, month_utc, day_utc, harness, provider, model,
        session_id, project, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, reasoning_tokens, cost_usd, cost_source, active_ms,
        source, external_ref, updated_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "evt-1", "local-m", Date.parse("2026-12-08T00:10:00.000Z"), "2026-12", "2026-12-08",
      "codex", "openai", "gpt-6.2-sol", "ses-1", "/tmp/demo-project",
      500, 250, 1000, 100, 50, 0.12, "builtin", 3000, "native:codex", "ref-1", Date.now(),
    );
    db.close();

    const outPath = path.join(dir, "report.html");
    const res = await runPresenter([
      "export-html",
      "--store", storePath,
      "--home", dir,
      "--out", outPath,
      "--options", JSON.stringify({ initial: { lang: "zh", dark: true } }),
    ]);
    assert.equal(res.exitCode, 0, res.stderr);
    const meta = JSON.parse(res.stdout);
    assert.equal(meta.ok, true);
    assert.equal(meta.path, outPath);
    assert.ok(meta.bytes > 10_000);

    const written = await readFile(outPath, "utf8");
    assert.ok(written.includes("<!DOCTYPE html>"));
    assert.ok(written.includes("gpt-6.2-sol"));
    assert.ok(written.includes("demo-project"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
