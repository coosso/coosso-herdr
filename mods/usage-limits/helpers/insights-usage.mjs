#!/usr/bin/env node
// Fast read-only helper for the Usage Limits Insights popover.
// Reads the last 30 days from CC Switch (~/.cc-switch/cc-switch.db) when
// available, falling back to Insights' local store.json.
import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildInsightsSummary, clampDayStartHour } from "../lib/insights-data.js";

function parseArgs(argv) {
  const opts = { home: os.homedir(), store: null, dayStartHour: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--home" && argv[i + 1]) {
      opts.home = argv[i + 1];
      i += 1;
    } else if (arg === "--store" && argv[i + 1]) {
      opts.store = argv[i + 1];
      i += 1;
    } else if (arg === "--day-start-hour" && argv[i + 1] != null) {
      opts.dayStartHour = clampDayStartHour(argv[i + 1]);
      i += 1;
    }
  }
  return opts;
}

function sqliteJson(db, sql) {
  return new Promise((resolve, reject) => {
    execFile("sqlite3", ["-readonly", "-json", db, sql], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()));
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : []);
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function readCcSwitch(db) {
  await access(db);
  const callsSql = `select app_type, model, pricing_model, session_id, created_at, input_token_semantics,
    input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd
    from proxy_request_logs`;
  const rollupsSql = `select date, app_type, model, pricing_model, input_token_semantics, request_count,
    input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, total_cost_usd
    from usage_daily_rollups`;
  const [calls, rollups] = await Promise.all([sqliteJson(db, callsSql), sqliteJson(db, rollupsSql)]);
  return { calls, rollups };
}

async function readStore(storePath) {
  if (!storePath) return [];
  try {
    const raw = await readFile(storePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.rows) ? parsed.rows : [];
  } catch {
    return [];
  }
}

async function main() {
  const { home, store, dayStartHour } = parseArgs(process.argv.slice(2));
  const nowMs = Date.now();
  const db = path.join(home, ".cc-switch", "cc-switch.db");

  let payload;
  try {
    const { calls, rollups } = await readCcSwitch(db);
    payload = buildInsightsSummary({ calls, rollups, source: "ccswitch", dayStartHour, nowMs });
  } catch {
    const fallbackRows = await readStore(store);
    payload = buildInsightsSummary({ fallbackRows, source: "store", dayStartHour, nowMs });
  }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err?.message ?? err}\n`);
  process.exitCode = 1;
});
