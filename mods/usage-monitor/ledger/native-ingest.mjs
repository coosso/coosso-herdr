// Incremental native log ingestors for the standalone SQLite usage ledger.
// Reads local agent transcripts/databases directly (Claude Code, Codex,
// Antigravity, Pi, OpenCode) with zero dependency on CC Switch.
// Once ingested into ledger.db, events survive upstream transcript pruning forever.
import { createHash } from "node:crypto";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";
import {
  antigravityConversation,
  antigravityProvider,
  decodeAntigravityGeneration,
  sessionMetadata,
  stepTimestamp,
} from "../stats/core/antigravity.mjs";
import { limitSlots } from "../limits/providers/codex.js";
import { openCodeQueries, parseOpenCodeUsage } from "../stats/core/opencode.mjs";
import { loadAccountResolver } from "./account-resolver.mjs";
import { loadPricingIndex, providerOf } from "./pricing.mjs";
import { resolveEventEffort } from "../shared/effort.js";
import {
  createEventWriter,
  createQuotaWriter,
  getCursor,
  getRollupCutoffs,
  setCursor,
  utcDay,
} from "./schema.mjs";

const MAX_TRAVERSAL = 100_000;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_BLOB = 16 * 1024 * 1024;
const NATIVE_PARSER_VERSION = 5;
const MIN_PLAUSIBLE_LATENCY_MS = 100;
const MAX_PLAUSIBLE_LATENCY_MS = 60 * 60 * 1000;
const SAME_FLUSH_SLACK_MS = 100;
const MAX_CHAIN_HOPS = 32;
const MAX_STATE_CHAIN = 128;
const MAX_STATE_API_REQS = 64;
const MAX_STATE_MSG_TIMINGS = 16;

function plausibleLatencyMs(ms) {
  if (!Number.isFinite(ms)) return 0;
  const delta = Math.floor(ms);
  return delta >= MIN_PLAUSIBLE_LATENCY_MS && delta <= MAX_PLAUSIBLE_LATENCY_MS ? delta : 0;
}

function estimatedLatencyMs(startMs, endMs) {
  if (!(startMs > 0) || !(endMs > startMs)) return 0;
  return plausibleLatencyMs(endMs - startMs);
}

function estimatedFirstTokenMs(startMs, firstOutputMs, latencyMs) {
  if (!(startMs > 0) || !(firstOutputMs > startMs) || !(latencyMs > 0)) return 0;
  const delta = Math.floor(firstOutputMs - startMs);
  return delta > 0 && delta <= latencyMs ? delta : 0;
}

function tailEntriesObject(map, limit) {
  const entries = [...map.entries()];
  return Object.fromEntries(entries.length > limit ? entries.slice(entries.length - limit) : entries);
}

export const DEFAULT_NATIVE_SOURCES = Object.freeze([
  { id: "claude", adapter: "claude", enabled: true, roots: ["~/.claude/projects"] },
  { id: "codex", adapter: "codex", enabled: true, roots: ["~/.codex/sessions", "~/.codex/archived_sessions"] },
  {
    id: "antigravity",
    adapter: "antigravity",
    enabled: true,
    roots: [
      "~/.gemini/antigravity-cli/conversations",
      "~/.gemini/antigravity/conversations",
    ],
  },
  { id: "pi", adapter: "pi", enabled: true, roots: ["~/.pi/agent/sessions"] },
  { id: "dsh", adapter: "dsh", enabled: true, roots: ["~/.dsh/sessions"] },
  { id: "copilot", adapter: "copilot", enabled: true, roots: ["~/.copilot/session-state"] },
  { id: "opencode", adapter: "opencode", enabled: true, roots: ["~/.local/share/opencode"] },
]);

const nonNegInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const nonNegFloat = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

function expandHome(raw, home) {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(home, value.slice(2));
  }
  return value;
}

function sha256Short(...parts) {
  const h = createHash("sha256");
  for (const p of parts) {
    h.update(String(p ?? ""));
    h.update("\u0000");
  }
  return h.digest("hex").slice(0, 24);
}

function parseTs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? Math.floor(num * 1000) : Math.floor(num);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function isEligibleFile(adapter, filePath) {
  const base = path.basename(filePath);
  if (adapter === "antigravity") {
    return filePath.endsWith(".db") && path.basename(path.dirname(filePath)) === "conversations";
  }
  if (adapter === "opencode") {
    return base !== "opencode-next.db" && /^opencode(?:-[a-zA-Z0-9._-]+)?\.db$/.test(base);
  }
  if (adapter === "codex") {
    return filePath.endsWith(".jsonl") || filePath.endsWith(".jsonl.zst");
  }
  if (adapter === "dsh") {
    return filePath.endsWith(".jsonl.zstd") || filePath.endsWith(".jsonl.zst") || filePath.endsWith(".jsonl");
  }
  if (adapter === "copilot") {
    return base === "events.jsonl";
  }
  return filePath.endsWith(".jsonl");
}

async function walkRoot(root, adapter) {
  const files = [];
  let canonical;
  try {
    canonical = await realpath(root);
    const st = await stat(canonical);
    if (st.isFile()) {
      return isEligibleFile(adapter, canonical) || adapter === "opencode" ? [canonical] : [];
    }
  } catch {
    return [];
  }

  const stack = [canonical];
  let visited = 0;
  while (stack.length > 0 && visited < MAX_TRAVERSAL) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_TRAVERSAL) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && isEligibleFile(adapter, full)) {
        files.push(full);
      } else if (entry.isSymbolicLink()) {
        try {
          const ls = await stat(full);
          if (ls.isFile() && isEligibleFile(adapter, full)) files.push(full);
        } catch {
          // Ignore broken symlinks.
        }
      }
    }
  }
  return files;
}

/**
 * Reads complete newline-terminated lines from a file starting at `offset`.
 * Returns `{ lines, nextOffset }` where `nextOffset` stops right after the last
 * newline so a partial line currently being written is deferred until complete.
 */
async function readAppendedLines(filePath, offset, fileSize) {
  if (fileSize <= offset) return { lines: [], nextOffset: offset };
  const length = fileSize - offset;
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    let readTotal = 0;
    while (readTotal < length) {
      const { bytesRead } = await fh.read(buf, readTotal, length - readTotal, offset + readTotal);
      if (bytesRead <= 0) break;
      readTotal += bytesRead;
    }
    const slice = buf.subarray(0, readTotal);
    const lastNl = slice.lastIndexOf(10);
    if (lastNl === -1) {
      return { lines: [], nextOffset: offset };
    }
    const completeBuf = slice.subarray(0, lastNl);
    const nextOffset = offset + lastNl + 1;
    const rawLines = completeBuf.toString("utf8").split("\n");
    const lines = [];
    for (const raw of rawLines) {
      const trimmed = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (!trimmed || trimmed.length > MAX_LINE_BYTES) continue;
      lines.push(trimmed);
    }
    return { lines, nextOffset };
  } finally {
    await fh.close();
  }
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function decompressZstdFrames(buf) {
  let pos = buf.indexOf(ZSTD_MAGIC, 0);
  if (pos === -1) return buf;
  const second = buf.indexOf(ZSTD_MAGIC, pos + 4);
  if (second === -1) {
    return zlib.zstdDecompressSync(pos === 0 ? buf : buf.subarray(pos));
  }
  const parts = [];
  while (pos !== -1) {
    let next = buf.indexOf(ZSTD_MAGIC, pos + 4);
    let decompressed = null;
    while (next !== -1) {
      try {
        decompressed = zlib.zstdDecompressSync(buf.subarray(pos, next));
        break;
      } catch {
        // Magic bytes may occur inside a compressed payload; advance to next boundary.
        next = buf.indexOf(ZSTD_MAGIC, next + 4);
      }
    }
    if (decompressed !== null) {
      parts.push(decompressed);
      pos = next;
      continue;
    }
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(pos)));
    } catch {
      // Ignore a trailing incomplete frame while a session is actively appending.
      if (parts.length === 0) throw new Error("Failed to decompress zstd stream");
    }
    break;
  }
  return Buffer.concat(parts);
}

async function readAllLinesCompressed(filePath) {
  const compressed = await readFile(filePath);
  if (typeof zlib.zstdDecompressSync !== "function") {
    throw new Error("Node runtime lacks zlib.zstdDecompressSync");
  }
  const text = decompressZstdFrames(compressed).toString("utf8");
  return text.split(/\r?\n/).filter((l) => l.length > 0 && l.length <= MAX_LINE_BYTES);
}

// ---------------------------------------------------------------------------
// Claude Code JSONL ingestor

function claudeCacheWrite(usage) {
  if (Number.isFinite(usage?.cache_creation_input_tokens)) {
    return nonNegInt(usage.cache_creation_input_tokens);
  }
  if (usage?.cache_creation && typeof usage.cache_creation === "object") {
    let sum = 0;
    for (const v of Object.values(usage.cache_creation)) {
      if (Number.isFinite(v) && v > 0) sum += v;
    }
    return nonNegInt(sum);
  }
  return 0;
}

function tzOffsetMsAt(utcMs, timeZone) {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts = Object.fromEntries(fmt.formatToParts(new Date(utcMs)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
    const h = parts.hour === 24 ? 0 : parts.hour;
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, h, parts.minute, parts.second);
    return asUtc - utcMs;
  } catch {
    return null;
  }
}

function parseClaudeRateLimitHit(rec, tsMs) {
  if (!tsMs) return null;
  const isRl = rec.error === "rate_limit" || rec.isApiErrorMessage === true;
  if (!isRl) return null;
  const content = rec.message?.content;
  const text = Array.isArray(content)
    ? content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ")
    : (typeof content === "string" ? content : "");
  if (!text || !/limit/i.test(text) || !/resets?/i.test(text)) return null;

  const isWeekly = /week|7-day|7 day/i.test(text);
  const windowKind = isWeekly ? "7d" : "5h";
  const windowId = isWeekly ? "weekly_all" : "session";
  const durationSec = isWeekly ? 7 * 86400 : 5 * 3600;

  const m = /resets?\s+(?:([A-Za-z]{3})\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!m) return null;
  let hour = Number(m[3]) % 12;
  if (m[5].toLowerCase() === "pm") hour += 12;
  const minute = m[4] ? Number(m[4]) : 0;
  const tz = (m[6] || "").trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  const offset = tzOffsetMsAt(tsMs, tz);
  if (offset === null) return null;
  const wall = new Date(tsMs + offset);
  let year = wall.getUTCFullYear();
  let month = wall.getUTCMonth();
  let day = wall.getUTCDate();
  if (m[1] && m[2]) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const parsedMonth = months.indexOf(m[1].toLowerCase());
    if (parsedMonth >= 0) {
      month = parsedMonth;
      day = Number(m[2]);
      if (month < wall.getUTCMonth() - 6) year += 1;
    }
  }
  let candidateMs = Date.UTC(year, month, day, hour, minute, 0) - offset;
  const refinedOffset = tzOffsetMsAt(candidateMs, tz);
  if (refinedOffset !== null) candidateMs = Date.UTC(year, month, day, hour, minute, 0) - refinedOffset;
  if (candidateMs < tsMs - 60_000) {
    candidateMs += 86400_000;
    const nextOffset = tzOffsetMsAt(candidateMs, tz);
    if (nextOffset !== null && refinedOffset !== null) candidateMs += (refinedOffset - nextOffset);
  }
  if (candidateMs < tsMs - 120_000 || candidateMs > tsMs + (durationSec + 3600) * 1000) return null;
  return {
    accountId: "claude",
    harness: "claude",
    poolId: "default",
    windowKind,
    windowId,
    durationSec,
    resetsAtMs: candidateMs,
    observedAtMs: tsMs,
    usedPercent: 100,
    exhausted: true,
    source: "claude_limit_hit",
  };
}

async function ingestClaudeFile(filePath, info, ctx) {
  const cursorKey = `native:claude:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  const sameFile = prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino) && prev.size <= info.size;
  if (sameFile && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    return { skipped: true, inserted: 0, merged: 0 };
  }
  const startOffset = sameFile ? nonNegInt(prev.offset) : 0;
  const { lines, nextOffset } = await readAppendedLines(filePath, startOffset, info.size);
  const state = sameFile && prev.state
    ? { ...prev.state }
    : { sessionId: "", project: "unknown", fallbackTs: null, accountUuid: "" };
  const chain = new Map(Object.entries(state.recentChain ?? {}));
  const apiRequests = new Map(Object.entries(state.recentApiReqs ?? {}));
  const msgTimings = new Map(Object.entries(state.recentMsgTimings ?? {}));
  const resolveClaudeStartMs = (timing) => {
    let chainStart = 0;
    let cursor = timing.firstParent || "";
    for (let hop = 0; hop < MAX_CHAIN_HOPS && cursor; hop += 1) {
      const node = chain.get(cursor);
      if (!node) break;
      if (!node.a) {
        if (node.t > 0) chainStart = node.t;
        break;
      }
      cursor = node.p || "";
    }
    const sentMs = timing.requestRef ? (apiRequests.get(timing.requestRef) || 0) : 0;
    if (chainStart > 0 && sentMs > 0) return Math.max(chainStart, sentMs);
    return chainStart || sentMs;
  };
  const cutoff = ctx.cutoffs.get("claude") ?? null;
  let inserted = 0;
  let merged = 0;

  for (const line of lines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    const sid = typeof (rec.sessionId ?? rec.session_id) === "string" ? (rec.sessionId ?? rec.session_id) : "";
    if (sid) state.sessionId = sid;
    if (typeof rec.cwd === "string" && rec.cwd) state.project = rec.cwd;
    if (typeof rec.accountUuid === "string" && rec.accountUuid) state.accountUuid = rec.accountUuid;
    const tsMs = parseTs(rec.timestamp) ?? state.fallbackTs;
    if (tsMs && !state.fallbackTs) state.fallbackTs = tsMs;

    if (typeof rec.uuid === "string" && rec.uuid) {
      chain.set(rec.uuid, {
        p: typeof rec.parentUuid === "string" ? rec.parentUuid : "",
        t: parseTs(rec.timestamp) ?? 0,
        a: rec.type === "attachment" ? 1 : 0,
      });
    }
    if (rec.type === "api-request" && typeof rec.id === "string" && rec.id) {
      const reqTs = parseTs(rec.timestamp);
      if (reqTs) apiRequests.set(rec.id, reqTs);
    }

    if (rec.type === "system" && rec.subtype === "turn_duration" && Number.isFinite(rec.durationMs) && rec.durationMs > 0) {
      if (state.lastEventId) {
        ctx.db.prepare("UPDATE usage_events SET active_ms = MAX(active_ms, ?) WHERE event_id = ?")
          .run(nonNegInt(rec.durationMs), state.lastEventId);
      }
      continue;
    }

    if (rec.error === "rate_limit" || rec.isApiErrorMessage === true) {
      const rlSnap = parseClaudeRateLimitHit(rec, tsMs);
      if (rlSnap) {
        const accountId = ctx.resolver ? ctx.resolver.resolveClaudeAccount(state.accountUuid) : "claude";
        ctx.quotaWriter.record({ ...rlSnap, accountId, machineId: ctx.machineId });
      }
    }

    if (rec.type !== "assistant" || !rec.message || typeof rec.message !== "object") continue;
    if (!tsMs) continue;
    if (cutoff && utcDay(tsMs) <= cutoff) continue;

    const msg = rec.message;
    const msgId = typeof msg.id === "string" && msg.id ? msg.id : "";
    let latencyMs = 0;
    let firstTokenMs = 0;
    if (msgId) {
      const blockEndMs = parseTs(rec.timestamp) ?? 0;
      let timing = msgTimings.get(msgId);
      if (!timing) {
        const startsAtFirstBlock = rec.apiBlockIndex == null || rec.apiBlockIndex === 0;
        let firstOutputMs = 0;
        const thinkDur = Number(rec.thinkingDurationMs);
        if (startsAtFirstBlock && blockEndMs > 0 && Number.isFinite(thinkDur) && thinkDur > 0
          && Array.isArray(msg.content) && msg.content[0]?.type === "thinking") {
          firstOutputMs = Math.floor(blockEndMs - thinkDur);
        }
        timing = {
          firstParent: typeof rec.parentUuid === "string" ? rec.parentUuid : "",
          requestRef: typeof rec.requestRef === "string" ? rec.requestRef : "",
          startsAtFirstBlock,
          firstOutputMs,
          endMs: blockEndMs,
        };
        msgTimings.set(msgId, timing);
      } else if (blockEndMs > timing.endMs) {
        timing.endMs = blockEndMs;
      }
      if (msg.stop_reason && timing.startsAtFirstBlock && timing.endMs > 0) {
        const startMs = resolveClaudeStartMs(timing);
        latencyMs = estimatedLatencyMs(startMs, timing.endMs);
        if (latencyMs > 0 && timing.firstOutputMs > 0) {
          firstTokenMs = estimatedFirstTokenMs(startMs, timing.firstOutputMs, latencyMs);
        }
      }
    }
    const usage = msg.usage && typeof msg.usage === "object" ? msg.usage : null;
    if (!usage) continue;

    const inputTokens = nonNegInt(usage.input_tokens);
    const outputTokens = nonNegInt(usage.output_tokens);
    const cacheReadTokens = nonNegInt(usage.cache_read_input_tokens);
    const cacheWriteTokens = claudeCacheWrite(usage);
    const reasoningTokens = nonNegInt(usage.output_tokens_details?.thinking_tokens);
    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) continue;

    const model = typeof msg.model === "string" && msg.model ? msg.model : "unknown";
    const provider = providerOf(model, "claude");
    const effort = resolveEventEffort(rec.perTurnEffort || rec.effort, model);
    const sessionId = sid || state.sessionId || path.basename(filePath, ".jsonl");
    const project = (typeof rec.cwd === "string" && rec.cwd) ? rec.cwd : (state.project || "unknown");
    const eventId = msgId
      ? `claude:${msgId}`
      : (typeof rec.uuid === "string" && rec.uuid ? `claude:uuid:${rec.uuid}` : `claude:h:${sha256Short(sessionId, tsMs, line)}`);
    const costUsd = ctx.pricing.calculateCost(model, {
      input: inputTokens,
      output: outputTokens,
      cacheRead: cacheReadTokens,
      cacheWrite: cacheWriteTokens,
    });

    const res = ctx.writer.upsert({
      eventId,
      machineId: ctx.machineId,
      tsMs,
      harness: "claude",
      provider,
      model,
      sessionId,
      project,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      costUsd,
      costSource: costUsd > 0 ? "pricing" : "none",
      latencyMs,
      firstTokenMs,
      source: "native",
      effort,
      accountId: ctx.resolver ? ctx.resolver.resolveClaudeAccount(state.accountUuid) : "claude",
    });
    state.lastEventId = eventId;
    if (res.inserted) inserted += 1;
    else if (res.merged) merged += 1;
  }

  state.recentChain = tailEntriesObject(chain, MAX_STATE_CHAIN);
  state.recentApiReqs = tailEntriesObject(apiRequests, MAX_STATE_API_REQS);
  state.recentMsgTimings = tailEntriesObject(msgTimings, MAX_STATE_MSG_TIMINGS);

  setCursor(ctx.db, cursorKey, {
    v: NATIVE_PARSER_VERSION,
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
    offset: nextOffset,
    state,
  });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// Codex JSONL / .jsonl.zst ingestor

function codexUuidV7Ms(id) {
  const m = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(String(id ?? ""));
  return m ? Number.parseInt(m[1] + m[2], 16) : null;
}

function codexVectorFrom(u) {
  if (!u || typeof u !== "object") return null;
  const rawInput = nonNegInt(u.input_tokens);
  const cacheRead = Math.min(rawInput, nonNegInt(u.cached_input_tokens ?? u.cache_read_input_tokens));
  const cacheWrite = Math.min(rawInput - cacheRead, nonNegInt(u.cache_write_input_tokens ?? u.cache_creation_input_tokens));
  const input = Math.max(0, rawInput - cacheRead - cacheWrite);
  const output = nonNegInt(u.output_tokens);
  const reasoning = nonNegInt(u.reasoning_output_tokens);
  return { rawInput, input, output, cacheRead, cacheWrite, reasoning };
}

async function ingestCodexFile(filePath, info, ctx) {
  const compressed = filePath.endsWith(".zst");
  const cursorKey = `native:codex:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  const sameFile = prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino) && prev.size <= info.size;
  if (sameFile && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    return { skipped: true, inserted: 0, merged: 0 };
  }

  let lines;
  let nextOffset = info.size;
  let state;
  if (compressed) {
    lines = await readAllLinesCompressed(filePath);
    state = null;
  } else {
    const startOffset = sameFile ? nonNegInt(prev.offset) : 0;
    const read = await readAppendedLines(filePath, startOffset, info.size);
    lines = read.lines;
    nextOffset = read.nextOffset;
    state = sameFile && prev.state ? { ...prev.state } : null;
  }

  if (!state) {
    const fileMatch = /[-_]([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i.exec(filePath);
    state = {
      sessionId: fileMatch?.[1] ?? path.basename(filePath),
      project: "unknown",
      model: "unknown",
      effort: "",
      codexAccountId: "",
      fallbackTs: null,
      ordinal: 0,
      forkReplay: false,
      forkStartMs: null,
      firstChildOrdinal: null,
      hasTokenUsageRecords: false,
      lastTotalRaw: null,
      lastTotalKey: "",
      timer: {
        lastBoundaryMs: 0,
        lastTokenCountMs: 0,
        requestStartMs: 0,
        lastModelOutputMs: 0,
        toolOutputAfterModelOutputMs: 0,
        firstOutputMs: 0,
      },
    };
  }
  if (!state.timer) {
    state.timer = {
      lastBoundaryMs: 0,
      lastTokenCountMs: 0,
      requestStartMs: 0,
      lastModelOutputMs: 0,
      toolOutputAfterModelOutputMs: 0,
      firstOutputMs: 0,
    };
  }
  const finishCodexTimer = (endCandidateMs, { fromUsageRecord = false } = {}) => {
    const t = state.timer;
    const startMs = t.requestStartMs || t.lastBoundaryMs;
    const firstOutputMs = t.firstOutputMs;
    const waitedForTools = !fromUsageRecord
      && t.toolOutputAfterModelOutputMs > 0
      && (!(endCandidateMs > 0) || endCandidateMs - t.toolOutputAfterModelOutputMs <= SAME_FLUSH_SLACK_MS);
    const endMs = waitedForTools && t.lastModelOutputMs > 0 ? t.lastModelOutputMs : endCandidateMs;
    state.timer = {
      lastBoundaryMs: Math.max(t.lastBoundaryMs, endCandidateMs || 0),
      lastTokenCountMs: endCandidateMs || t.lastTokenCountMs,
      requestStartMs: 0,
      lastModelOutputMs: 0,
      toolOutputAfterModelOutputMs: 0,
      firstOutputMs: 0,
    };
    const latencyMs = estimatedLatencyMs(startMs, endMs);
    const firstTokenMs = latencyMs > 0 && firstOutputMs > 0
      ? estimatedFirstTokenMs(startMs, firstOutputMs, latencyMs)
      : 0;
    return { latencyMs, firstTokenMs };
  };

  const cutoff = ctx.cutoffs.get("codex") ?? null;
  let inserted = 0;
  let merged = 0;

  for (const line of lines) {
    state.ordinal += 1;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    const payload = rec.payload && typeof rec.payload === "object" ? rec.payload : {};
    const tsMs = parseTs(rec.timestamp) ?? state.fallbackTs;
    if (tsMs && !state.fallbackTs) state.fallbackTs = tsMs;

    if (rec.type === "session_meta") {
      const id = String(payload.id ?? payload.session_id ?? payload.thread_id ?? "").trim();
      if (id) state.sessionId = id;
      if (typeof payload.cwd === "string" && payload.cwd) state.project = payload.cwd;
      if (typeof payload.creator_account_id === "string" && payload.creator_account_id) {
        state.codexAccountId = payload.creator_account_id;
      }
      const metaTs = parseTs(payload.timestamp ?? rec.timestamp);
      if (metaTs) state.fallbackTs = metaTs;

      const hasHistoryBase = Boolean(payload.history_base && typeof payload.history_base === "object" && payload.history_base.thread_id);
      const forkParent = String(payload.forked_from_id ?? payload.parent_thread_id ?? "").trim();
      if (Number.isSafeInteger(payload.subagent_history_start_ordinal) && payload.subagent_history_start_ordinal >= 0) {
        state.firstChildOrdinal = payload.subagent_history_start_ordinal;
      }
      const forkStartMs = codexUuidV7Ms(id);
      if (!hasHistoryBase && ((forkParent && forkStartMs !== null) || state.firstChildOrdinal !== null)) {
        state.forkReplay = true;
        state.forkStartMs = forkStartMs;
      }
      continue;
    }

    if (state.forkReplay) {
      const recOrdinal = Number.isSafeInteger(rec.ordinal) ? rec.ordinal : state.ordinal;
      const turnId = String(payload.turn_id ?? payload.root_turn_id ?? "");
      const turnMs = codexUuidV7Ms(turnId);
      const ended = (state.firstChildOrdinal !== null && recOrdinal >= state.firstChildOrdinal)
        || (state.forkStartMs !== null && turnMs !== null && turnMs > state.forkStartMs)
        || (payload.thread_id === state.sessionId && rec.type === "event_msg" && payload.type === "thread_settings_applied");
      if (ended) {
        state.forkReplay = false;
      } else {
        // Track cumulative baseline during replay so post-fork deltas only count child work.
        if (rec.type === "event_msg" && payload.type === "token_count" && payload.info?.total_token_usage) {
          const v = codexVectorFrom(payload.info.total_token_usage);
          if (v) state.lastTotalRaw = [v.rawInput, v.cacheRead, v.cacheWrite, v.output, v.reasoning];
        }
        continue;
      }
    }

    if (rec.type === "turn_context") {
      if (tsMs) state.timer.lastBoundaryMs = Math.max(state.timer.lastBoundaryMs, tsMs);
      if (typeof payload.model === "string" && payload.model) state.model = payload.model;
      if (typeof payload.cwd === "string" && payload.cwd) state.project = payload.cwd;
      const turnEffort = payload.effort ?? payload.collaboration_mode?.settings?.reasoning_effort;
      if (typeof turnEffort === "string" && turnEffort) state.effort = resolveEventEffort(turnEffort, state.model);
      continue;
    }

    if (rec.type === "response_item" && tsMs) {
      const itemType = String(payload.type ?? "");
      const t = state.timer;
      if (itemType === "message") {
        if (payload.role === "assistant") {
          const trailsTokenCount = !t.requestStartMs && t.lastTokenCountMs > 0 && tsMs - t.lastTokenCountMs <= SAME_FLUSH_SLACK_MS;
          if (!trailsTokenCount) {
            if (!t.requestStartMs) t.requestStartMs = t.lastBoundaryMs;
            t.lastModelOutputMs = tsMs;
            t.toolOutputAfterModelOutputMs = 0;
          }
        } else {
          t.lastBoundaryMs = Math.max(t.lastBoundaryMs, tsMs);
        }
      } else if (itemType === "reasoning" || itemType.endsWith("_call")) {
        const trailsTokenCount = !t.requestStartMs && t.lastTokenCountMs > 0 && tsMs - t.lastTokenCountMs <= SAME_FLUSH_SLACK_MS;
        if (!trailsTokenCount) {
          if (!t.requestStartMs) t.requestStartMs = t.lastBoundaryMs;
          t.lastModelOutputMs = tsMs;
          t.toolOutputAfterModelOutputMs = 0;
        }
      } else if (itemType.endsWith("_output")) {
        t.lastBoundaryMs = Math.max(t.lastBoundaryMs, tsMs);
        if (t.lastModelOutputMs > 0) t.toolOutputAfterModelOutputMs = tsMs;
      }
      continue;
    }

    if (rec.type === "event_msg" && (payload.type === "task_started" || payload.type === "turn_aborted") && tsMs) {
      state.timer = {
        lastBoundaryMs: Math.max(state.timer.lastBoundaryMs, tsMs),
        lastTokenCountMs: state.timer.lastTokenCountMs,
        requestStartMs: 0,
        lastModelOutputMs: 0,
        toolOutputAfterModelOutputMs: 0,
        firstOutputMs: 0,
      };
      continue;
    }

    if (rec.type === "event_msg" && payload.type === "item_completed") {
      const itemType = payload.item?.type;
      const startedAt = parseTs(payload.started_at_ms);
      if ((itemType === "Reasoning" || itemType === "AgentMessage") && startedAt) {
        state.timer.firstOutputMs = state.timer.firstOutputMs > 0
          ? Math.min(state.timer.firstOutputMs, startedAt)
          : startedAt;
      }
      continue;
    }

    if (rec.type === "token_usage_record") {
      state.hasTokenUsageRecords = true;
      const timing = finishCodexTimer(tsMs || 0, { fromUsageRecord: true });
      const v = codexVectorFrom(payload.usage);
      if (!v || !tsMs) continue;
      if (v.input + v.output + v.cacheRead + v.cacheWrite === 0) continue;
      if (cutoff && utcDay(tsMs) <= cutoff) continue;

      const sessionId = String(payload.thread_id ?? payload.session_id ?? state.sessionId);
      const model = typeof payload.model === "string" && payload.model ? payload.model : state.model;
      const effort = resolveEventEffort(payload.effort || state.effort, model);
      const responseId = typeof payload.response_id === "string" && payload.response_id ? payload.response_id : "";
      const eventId = responseId
        ? `codex:resp:${responseId}`
        : `codex:tur:${sha256Short(sessionId, payload.turn_id, tsMs, v.input, v.output, v.cacheRead, v.cacheWrite)}`;
      const costUsd = ctx.pricing.calculateCost(model, v);

      const res = ctx.writer.upsert({
        eventId,
        machineId: ctx.machineId,
        tsMs,
        harness: "codex",
        provider: providerOf(model, "codex"),
        model,
        sessionId,
        project: state.project || "unknown",
        inputTokens: v.input,
        outputTokens: v.output,
        cacheReadTokens: v.cacheRead,
        cacheWriteTokens: v.cacheWrite,
        reasoningTokens: v.reasoning,
        costUsd,
        costSource: costUsd > 0 ? "pricing" : "none",
        latencyMs: timing.latencyMs,
        firstTokenMs: timing.firstTokenMs,
        source: "native",
        effort,
        accountId: ctx.resolver ? ctx.resolver.resolveCodexAccount(state.codexAccountId) : "codex",
      }, { matchCrossSource: true, matchWindowMs: 15_000 });
      if (res.inserted) inserted += 1;
      else if (res.merged) merged += 1;
      continue;
    }

    if (rec.type === "event_msg" && payload.type === "token_count") {
      if (tsMs && payload.rate_limits && typeof payload.rate_limits === "object") {
        const rl = payload.rate_limits;
        const limitId = String(rl.limit_id || "codex").trim() || "codex";
        const plan = typeof rl.plan_type === "string" ? rl.plan_type : "";
        for (const [slot, win] of limitSlots(rl, "window_minutes")) {
          if (!win || win.used_percent == null || !win.resets_at) continue;
          const mins = Number(win.window_minutes) || (slot === "secondary" ? 10080 : 300);
          const windowKind = mins >= 1440 ? "7d" : "5h";
          const resetsAtMs = parseTs(win.resets_at);
          if (!resetsAtMs) continue;
          ctx.quotaWriter.record({
            accountId: ctx.resolver ? ctx.resolver.resolveCodexAccount(state.codexAccountId) : "codex",
            harness: "codex",
            poolId: limitId,
            windowKind,
            windowId: `${limitId}:${slot}`,
            durationSec: mins * 60,
            resetsAtMs,
            observedAtMs: tsMs,
            usedPercent: Number(win.used_percent),
            plan,
            source: "codex_log",
            machineId: ctx.machineId,
          });
        }
      }
      if (state.hasTokenUsageRecords) continue;
      if (!tsMs) continue;
      const infoObj = payload.info && typeof payload.info === "object" ? payload.info : {};
      const totalV = codexVectorFrom(infoObj.total_token_usage);
      const lastV = codexVectorFrom(infoObj.last_token_usage);
      let charge = null;
      if (totalV) {
        const curr = [totalV.rawInput, totalV.cacheRead, totalV.cacheWrite, totalV.output, totalV.reasoning];
        const key = curr.join(",");
        if (key === state.lastTotalKey) continue;
        state.lastTotalKey = key;
        if (state.lastTotalRaw) {
          const dRawIn = Math.max(0, curr[0] - state.lastTotalRaw[0]);
          const dRead = Math.min(dRawIn, Math.max(0, curr[1] - state.lastTotalRaw[1]));
          const dWrite = Math.min(dRawIn - dRead, Math.max(0, curr[2] - state.lastTotalRaw[2]));
          const dOut = Math.max(0, curr[3] - state.lastTotalRaw[3]);
          const dReas = Math.max(0, curr[4] - state.lastTotalRaw[4]);
          // If total reset downward (resumed/compacted), fall back to last_token_usage.
          const decreased = curr[0] < state.lastTotalRaw[0] || curr[3] < state.lastTotalRaw[3];
          charge = decreased && lastV
            ? lastV
            : { input: Math.max(0, dRawIn - dRead - dWrite), output: dOut, cacheRead: dRead, cacheWrite: dWrite, reasoning: dReas };
        } else {
          charge = lastV ?? totalV;
        }
        state.lastTotalRaw = curr;
      } else if (lastV) {
        charge = lastV;
      }
      if (!charge || charge.input + charge.output + charge.cacheRead + charge.cacheWrite === 0) continue;
      const timing = finishCodexTimer(tsMs, { fromUsageRecord: false });
      if (cutoff && utcDay(tsMs) <= cutoff) continue;

      const sessionId = String(payload.thread_id ?? payload.session_id ?? state.sessionId);
      const model = state.model || "unknown";
      const effort = resolveEventEffort(state.effort, model);
      const responseId = typeof payload.response_id === "string" && payload.response_id ? payload.response_id : "";
      const eventId = responseId
        ? `codex:resp:${responseId}`
        : `codex:tc:${sha256Short(sessionId, tsMs, state.lastTotalKey || "", charge.input, charge.output, charge.cacheRead)}`;
      const costUsd = ctx.pricing.calculateCost(model, charge);

      const res = ctx.writer.upsert({
        eventId,
        machineId: ctx.machineId,
        tsMs,
        harness: "codex",
        provider: providerOf(model, "codex"),
        model,
        sessionId,
        project: state.project || "unknown",
        inputTokens: charge.input,
        outputTokens: charge.output,
        cacheReadTokens: charge.cacheRead,
        cacheWriteTokens: charge.cacheWrite,
        reasoningTokens: charge.reasoning,
        costUsd,
        costSource: costUsd > 0 ? "pricing" : "none",
        latencyMs: timing.latencyMs,
        firstTokenMs: timing.firstTokenMs,
        source: "native",
        effort,
        accountId: ctx.resolver ? ctx.resolver.resolveCodexAccount(state.codexAccountId) : "codex",
      }, { matchCrossSource: true, matchWindowMs: 15_000 });
      if (res.inserted) inserted += 1;
      else if (res.merged) merged += 1;
    }
  }

  setCursor(ctx.db, cursorKey, {
    v: NATIVE_PARSER_VERSION,
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
    offset: nextOffset,
    state: compressed ? null : state,
  });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// Antigravity SQLite (.db) ingestor

async function ingestAntigravityDb(filePath, info, ctx) {
  let wal = null;
  try {
    wal = await stat(`${filePath}-wal`);
  } catch {
    // No active WAL.
  }
  const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}`;
  const cursorKey = `native:antigravity:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  if (prev && prev.v === NATIVE_PARSER_VERSION && prev.fingerprint === fingerprint) {
    return { skipped: true, inserted: 0, merged: 0 };
  }

  const cutoff = ctx.cutoffs.get("antigravity") ?? null;
  const conversation = antigravityConversation(filePath);
  let db;
  let inserted = 0;
  let merged = 0;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    const limited = `CASE WHEN octet_length(data) <= ${MAX_BLOB} THEN data ELSE NULL END`;
    let session = { timestamp: null, project: "unknown" };
    try {
      const meta = db.prepare(`SELECT ${limited} AS data FROM trajectory_metadata_blob WHERE id = 'main'`).get();
      if (meta?.data) session = sessionMetadata(meta.data);
    } catch {
      // Optional metadata table.
    }
    const stepQuery = db.prepare(`SELECT CASE WHEN octet_length(metadata) <= ${MAX_BLOB} THEN metadata ELSE NULL END AS data FROM steps WHERE idx = ?`);
    const rows = db.prepare(`SELECT idx, ${limited} AS data FROM gen_metadata ORDER BY idx`).all();

    for (const record of rows) {
      if (!record.data) continue;
      let generations;
      try {
        generations = decodeAntigravityGeneration(record.data);
      } catch {
        continue;
      }
      for (let index = 0; index < generations.length; index += 1) {
        const gen = generations[index];
        let tsMs = null;
        if (gen.step !== null && gen.responseId) {
          try {
            const step = stepQuery.get(gen.step);
            tsMs = stepTimestamp(step?.data, gen.responseId);
          } catch {
            // Fall back to session timestamp or mtime.
          }
        }
        if (tsMs === null) tsMs = session.timestamp ?? Math.floor(info.mtimeMs);
        if (!tsMs || (cutoff && utcDay(tsMs) <= cutoff)) continue;

        const model = gen.model || "unknown";
        const effort = resolveEventEffort("", model, gen.modelLabel);
        const provider = antigravityProvider(model) !== "unknown"
          ? antigravityProvider(model)
          : providerOf(model, "antigravity");
        const eventId = gen.step !== null
          ? (index === 0 ? `antigravity:${conversation}:${gen.step}` : `antigravity:${conversation}:${gen.step}:${index}`)
          : (gen.responseId
            ? `antigravity:resp:${gen.responseId}`
            : `antigravity:gen:${conversation}:${record.idx}:${index}`);
        const costUsd = ctx.pricing.calculateCost(model, gen.tokens);

        const res = ctx.writer.upsert({
          eventId,
          machineId: ctx.machineId,
          tsMs,
          harness: "antigravity",
          provider,
          model,
          sessionId: conversation,
          project: session.project || "unknown",
          inputTokens: gen.tokens.input,
          outputTokens: gen.tokens.output,
          cacheReadTokens: gen.tokens.cacheRead,
          cacheWriteTokens: gen.tokens.cacheWrite,
          reasoningTokens: gen.tokens.reasoning,
          costUsd,
          costSource: costUsd > 0 ? "pricing" : "none",
          latencyMs: nonNegInt(gen.latencyMs),
          firstTokenMs: nonNegInt(gen.firstTokenMs),
          source: "native",
          effort,
          accountId: ctx.resolver ? ctx.resolver.resolveAgyAccount({ conversationId: conversation, tsMs }) : "agy",
        }, { matchCrossSource: true, matchWindowMs: 15_000 });
        if (res.inserted) inserted += 1;
        else if (res.merged) merged += 1;
      }
    }
  } catch {
    return { skipped: false, inserted: 0, merged: 0, error: true };
  } finally {
    try { db?.close(); } catch { /* best effort */ }
  }

  setCursor(ctx.db, cursorKey, { v: NATIVE_PARSER_VERSION, fingerprint });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// Pi JSONL ingestor

async function ingestPiFile(filePath, info, ctx) {
  const cursorKey = `native:pi:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  const sameFile = prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino) && prev.size <= info.size;
  if (sameFile && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    return { skipped: true, inserted: 0, merged: 0 };
  }
  const startOffset = sameFile ? nonNegInt(prev.offset) : 0;
  const { lines, nextOffset } = await readAppendedLines(filePath, startOffset, info.size);
  const state = sameFile && prev.state
    ? { ...prev.state }
    : { sessionId: path.basename(filePath, ".jsonl"), project: "unknown", headerTs: null };
  const cutoff = ctx.cutoffs.get("pi") ?? null;
  let inserted = 0;
  let merged = 0;

  const recordUsage = (usage, { sessionId, project, tsMs, model, provider, identity, latencyMs = 0 }) => {
    if (!usage || typeof usage !== "object" || !tsMs) return;
    if (cutoff && utcDay(tsMs) <= cutoff) return;
    const inputTokens = nonNegInt(usage.input);
    const outputTokens = nonNegInt(usage.output);
    const cacheReadTokens = nonNegInt(usage.cacheRead);
    const cacheWriteTokens = nonNegInt(usage.cacheWrite);
    const reasoningTokens = nonNegInt(usage.reasoning);
    const exactCost = nonNegFloat(usage.cost?.total);
    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0 && exactCost === 0) return;

    const cleanModel = typeof model === "string" && model ? model : "unknown";
    const cleanProvider = (typeof provider === "string" && provider && provider !== "unknown")
      ? provider
      : providerOf(cleanModel, "pi");
    const costUsd = exactCost > 0
      ? exactCost
      : ctx.pricing.calculateCost(cleanModel, {
        input: inputTokens,
        output: outputTokens,
        cacheRead: cacheReadTokens,
        cacheWrite: cacheWriteTokens,
      });
    const eventId = `pi:${sessionId}:${identity}`;
    const res = ctx.writer.upsert({
      eventId,
      machineId: ctx.machineId,
      tsMs,
      harness: "pi",
      provider: cleanProvider,
      model: cleanModel,
      sessionId,
      project: project || "unknown",
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      costUsd,
      costSource: exactCost > 0 ? "exact" : (costUsd > 0 ? "pricing" : "none"),
      latencyMs: nonNegInt(latencyMs),
      source: "native",
    }, { matchCrossSource: true, matchWindowMs: 15_000 });
    if (res.inserted) inserted += 1;
    else if (res.merged) merged += 1;
  };

  for (const line of lines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;

    if (rec.type === "session") {
      if (typeof rec.id === "string" && rec.id) state.sessionId = rec.id;
      if (typeof rec.cwd === "string" && rec.cwd) state.project = rec.cwd;
      state.headerTs = parseTs(rec.timestamp) ?? state.headerTs;
      continue;
    }

    if (["usage", "compaction", "branch_summary"].includes(rec.type) && rec.usage) {
      const tsMs = parseTs(rec.timestamp) ?? state.headerTs;
      const id = rec.id || sha256Short(rec.type, tsMs, line);
      recordUsage(rec.usage, {
        sessionId: state.sessionId,
        project: state.project,
        tsMs,
        model: rec.model,
        provider: rec.provider,
        identity: `${rec.type}:${id}`,
      });
      continue;
    }

    if (rec.type === "message" && rec.message && typeof rec.message === "object") {
      const msg = rec.message;
      if (msg.role !== "assistant" && msg.role !== "toolResult") continue;
      if (!msg.usage) continue;
      const entryTs = parseTs(rec.timestamp);
      const msgTs = parseTs(msg.timestamp);
      const tsMs = entryTs ?? msgTs ?? state.headerTs;
      const reportedDur = Number(msg.duration ?? rec.duration);
      const latencyMs = Number.isFinite(reportedDur) && reportedDur > 0
        ? plausibleLatencyMs(Math.round(reportedDur))
        : (msgTs && entryTs ? estimatedLatencyMs(msgTs, entryTs) : 0);
      const id = rec.id ?? msg.responseId ?? msg.toolCallId ?? sha256Short(tsMs, line);
      recordUsage(msg.usage, {
        sessionId: state.sessionId,
        project: state.project,
        tsMs,
        model: msg.model,
        provider: msg.provider,
        identity: String(id),
        latencyMs,
      });
      continue;
    }

    if (rec.recordType === "message" && rec.role === "assistant" && rec.usage) {
      const runId = typeof rec.runId === "string" && rec.runId ? rec.runId : state.sessionId;
      const childIdx = Number.isInteger(rec.childIndex) ? rec.childIndex : 0;
      const tsMs = parseTs(rec.timestamp ?? rec.ts) ?? state.headerTs;
      const id = rec.message?.responseId ?? rec.responseId ?? sha256Short(runId, childIdx, tsMs, line);
      recordUsage(rec.usage, {
        sessionId: `sub:${runId}:${childIdx}`,
        project: typeof rec.cwd === "string" && rec.cwd ? rec.cwd : state.project,
        tsMs,
        model: rec.model ?? rec.message?.model,
        provider: rec.provider ?? rec.message?.provider,
        identity: String(id),
      });
    }
  }

  setCursor(ctx.db, cursorKey, {
    v: NATIVE_PARSER_VERSION,
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
    offset: nextOffset,
    state,
  });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// OpenCode SQLite ingestor

async function ingestOpenCodeDb(filePath, info, ctx) {
  let wal = null;
  try {
    wal = await stat(`${filePath}-wal`);
  } catch {
    // No WAL.
  }
  const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}`;
  const cursorKey = `native:opencode:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  if (prev && prev.v === NATIVE_PARSER_VERSION && prev.fingerprint === fingerprint) {
    return { skipped: true, inserted: 0, merged: 0 };
  }

  const cutoff = ctx.cutoffs.get("opencode") ?? null;
  let db;
  let inserted = 0;
  let merged = 0;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    const queries = openCodeQueries(db);
    for (const q of queries) {
      for (const row of q.all()) {
        const parsed = parseOpenCodeUsage(row, "opencode");
        if (!parsed) continue;
        const tsMs = parsed.timestamp;
        if (!tsMs || (cutoff && utcDay(tsMs) <= cutoff)) continue;
        const model = parsed.meta.model || "unknown";
        const provider = parsed.meta.provider && parsed.meta.provider !== "unknown"
          ? parsed.meta.provider
          : providerOf(model, "opencode");
        const costUsd = ctx.pricing.calculateCost(model, parsed.tokens);
        const eventId = `opencode:${parsed.kind}:${parsed.id}`;

        const res = ctx.writer.upsert({
          eventId,
          machineId: ctx.machineId,
          tsMs,
          harness: "opencode",
          provider,
          model,
          sessionId: parsed.meta.session || "",
          project: parsed.meta.project || "unknown",
          inputTokens: parsed.tokens.input,
          outputTokens: parsed.tokens.output,
          cacheReadTokens: parsed.tokens.cacheRead,
          cacheWriteTokens: parsed.tokens.cacheWrite,
          reasoningTokens: parsed.tokens.reasoning,
          costUsd,
          costSource: costUsd > 0 ? "pricing" : "none",
          activeMs: parsed.durationMs || 0,
          latencyMs: plausibleLatencyMs(parsed.durationMs || 0),
          source: "native",
        }, { matchCrossSource: true, matchWindowMs: 15_000 });
        if (res.inserted) inserted += 1;
        else if (res.merged) merged += 1;
      }
    }
  } catch {
    return { skipped: false, inserted: 0, merged: 0, error: true };
  } finally {
    try { db?.close(); } catch { /* best effort */ }
  }

  setCursor(ctx.db, cursorKey, { v: NATIVE_PARSER_VERSION, fingerprint });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// DSH (DeepSeek Harness) JSONL / multi-frame Zstd JSONL ingestor

async function ingestDshFile(filePath, info, ctx) {
  const cursorKey = `native:dsh:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  if (prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino)
    && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    return { skipped: true, inserted: 0, merged: 0 };
  }

  const lines = filePath.endsWith(".jsonl")
    ? (await readAppendedLines(filePath, 0, info.size)).lines
    : await readAllLinesCompressed(filePath);
  const cutoff = ctx.cutoffs.get("dsh") ?? null;
  let sessionId = path.basename(path.dirname(filePath)) || path.basename(filePath);
  let project = "unknown";
  let inserted = 0;
  let merged = 0;
  const stepStarts = new Map();

  for (const line of lines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (rec.type === "session") {
      if (typeof rec.id === "string" && rec.id) sessionId = rec.id;
      if (typeof rec.cwd === "string" && rec.cwd) project = rec.cwd;
      continue;
    }
    if (rec.type === "step/start") {
      const startTime = parseTs(rec.time ?? rec.timestamp);
      if (startTime) {
        stepStarts.set(`${rec.data?.turn ?? ""}:${rec.data?.step ?? ""}`, startTime);
      }
      continue;
    }
    if (rec.type !== "assistant/message") continue;
    const usage = rec.data?.usage;
    if (!usage || typeof usage !== "object") continue;

    const tsMs = parseTs(rec.time ?? rec.timestamp);
    if (!tsMs || (cutoff && utcDay(tsMs) <= cutoff)) continue;

    const stepKey = `${rec.data?.turn ?? ""}:${rec.data?.step ?? ""}`;
    const stepStart = stepStarts.get(stepKey) ?? 0;
    stepStarts.delete(stepKey);
    const latencyMs = stepStart > 0 ? estimatedLatencyMs(stepStart, tsMs) : 0;
    let firstOutputMs = 0;
    if (latencyMs > 0 && Array.isArray(rec.data?.stream)) {
      for (const chunk of rec.data.stream) {
        for (const candidate of [chunk?.time, chunk?.time0]) {
          const t = parseTs(candidate);
          if (t && (firstOutputMs === 0 || t < firstOutputMs)) firstOutputMs = t;
        }
      }
    }
    const firstTokenMs = latencyMs > 0 && firstOutputMs > 0
      ? estimatedFirstTokenMs(stepStart, firstOutputMs, latencyMs)
      : 0;

    const msg = rec.data?.message ?? {};
    const model = String(msg.source?.model || rec.data?.model || "unknown");
    const provider = providerOf(model, "dsh");
    const input = nonNegInt(usage.inputTokens ?? usage.input_tokens);
    const output = nonNegInt(usage.outputTokens ?? usage.output_tokens);
    const cacheRead = nonNegInt(usage.cacheReadTokens ?? usage.cache_read_tokens);
    const cacheWrite = nonNegInt(usage.cacheWriteTokens ?? usage.cache_write_tokens);
    const reasoning = nonNegInt(usage.reasoningTokens ?? usage.reasoning_tokens);
    if (input + output + cacheRead + cacheWrite === 0) continue;

    const costUsd = ctx.pricing.calculateCost(model, { input, output, cacheRead, cacheWrite });
    const msgId = typeof msg.id === "string" && msg.id ? msg.id : null;
    const eventId = msgId
      ? `dsh:${msgId}`
      : `dsh:hash:${sha256Short(sessionId, tsMs, model, input, output, cacheRead)}`;

    const res = ctx.writer.upsert({
      eventId,
      machineId: ctx.machineId,
      tsMs,
      harness: "dsh",
      provider,
      model,
      sessionId,
      project,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: reasoning,
      costUsd,
      costSource: costUsd > 0 ? "pricing" : "none",
      latencyMs,
      firstTokenMs,
      source: "native",
    }, { matchCrossSource: true, matchWindowMs: 15_000 });
    if (res.inserted) inserted += 1;
    else if (res.merged) merged += 1;
  }

  setCursor(ctx.db, cursorKey, {
    v: NATIVE_PARSER_VERSION,
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
  });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// GitHub Copilot session-state events.jsonl ingestor

async function readCopilotWorkspaceCwd(sessionDir) {
  try {
    const raw = await readFile(path.join(sessionDir, "workspace.yaml"), "utf8");
    const m = /^\s*cwd:\s*(.+?)\s*$/m.exec(raw);
    if (!m) return null;
    const val = m[1].trim().replace(/^["']|["']$/g, "");
    return val || null;
  } catch {
    return null;
  }
}

async function ingestCopilotFile(filePath, info, ctx) {
  const cursorKey = `native:copilot:${filePath}`;
  const prev = getCursor(ctx.db, cursorKey);
  const sameFile = prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino) && prev.size <= info.size;
  if (sameFile && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    return { skipped: true, inserted: 0, merged: 0 };
  }

  const startOffset = sameFile ? nonNegInt(prev.offset) : 0;
  const { lines, nextOffset } = await readAppendedLines(filePath, startOffset, info.size);
  const cutoff = ctx.cutoffs.get("copilot") ?? null;
  const sessionDir = path.dirname(filePath);
  const state = sameFile && prev.state
    ? { ...prev.state }
    : {
      sessionId: path.basename(sessionDir) || path.basename(filePath),
      project: (await readCopilotWorkspaceCwd(sessionDir)) || "unknown",
    };

  if (state.project === "unknown") {
    const wsCwd = await readCopilotWorkspaceCwd(sessionDir);
    if (wsCwd) state.project = wsCwd;
  }

  let inserted = 0;
  let merged = 0;

  for (const line of lines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;

    if (rec.type === "session.start") {
      if (typeof rec.data?.sessionId === "string" && rec.data.sessionId) state.sessionId = rec.data.sessionId;
      if (typeof rec.data?.cwd === "string" && rec.data.cwd) state.project = rec.data.cwd;
      continue;
    }
    if (rec.type === "hook.start" && state.project === "unknown") {
      if (typeof rec.data?.input?.cwd === "string" && rec.data.input.cwd) state.project = rec.data.input.cwd;
      continue;
    }
    if (rec.type !== "session.usage_record") continue;
    const usage = rec.data?.usage;
    if (!usage || typeof usage !== "object") continue;

    const tsMs = parseTs(rec.timestamp ?? rec.ts);
    if (!tsMs || (cutoff && utcDay(tsMs) <= cutoff)) continue;

    const model = String(usage.responseModel || usage.model || "unknown");
    const provider = providerOf(model, "copilot");
    const rawInput = nonNegInt(usage.inputTokens ?? usage.input_tokens);
    const cacheRead = nonNegInt(usage.cacheReadTokens ?? usage.cache_read_tokens);
    const cacheWrite = nonNegInt(usage.cacheWriteTokens ?? usage.cache_write_tokens);
    const input = Math.max(0, rawInput - cacheRead - cacheWrite);
    const output = nonNegInt(usage.outputTokens ?? usage.output_tokens);
    const reasoning = nonNegInt(usage.reasoningTokens ?? usage.reasoning_tokens);
    const activeMs = nonNegInt(usage.duration);
    const latencyMs = activeMs > 0 ? plausibleLatencyMs(activeMs) : 0;
    const rawTtft = nonNegInt(Math.round(Number(usage.timeToFirstTokenMs) || 0));
    const firstTokenMs = rawTtft > 0 && (latencyMs === 0 || rawTtft <= latencyMs) ? rawTtft : 0;
    if (input + output + cacheRead + cacheWrite === 0) continue;

    // Copilot's `usage.cost` is premium request credits (e.g. 1), not USD; compute USD via pricing table.
    const costUsd = ctx.pricing.calculateCost(model, { input, output, cacheRead, cacheWrite });
    const recId = (typeof rec.id === "string" && rec.id)
      || (typeof usage.apiCallId === "string" && usage.apiCallId)
      || (typeof usage.accounting?.usageId === "string" && usage.accounting.usageId)
      || null;
    const eventId = recId
      ? `copilot:${state.sessionId}:${recId}`
      : `copilot:hash:${sha256Short(state.sessionId, tsMs, model, input, output, cacheRead)}`;

    const res = ctx.writer.upsert({
      eventId,
      machineId: ctx.machineId,
      tsMs,
      harness: "copilot",
      provider,
      model,
      sessionId: state.sessionId,
      project: state.project,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: reasoning,
      costUsd,
      costSource: costUsd > 0 ? "pricing" : "none",
      activeMs,
      latencyMs,
      firstTokenMs,
      source: "native",
    }, { matchCrossSource: true, matchWindowMs: 15_000 });
    if (res.inserted) inserted += 1;
    else if (res.merged) merged += 1;
  }

  setCursor(ctx.db, cursorKey, {
    v: NATIVE_PARSER_VERSION,
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
    offset: nextOffset,
    state,
  });
  return { skipped: false, inserted, merged };
}

// ---------------------------------------------------------------------------
// Orchestrator

export async function ingestNativeLogs(ledgerDb, {
  home = os.homedir(),
  machineId,
  sources = DEFAULT_NATIVE_SOURCES,
  budgetMs = 15_000,
} = {}) {
  if (!machineId) throw new Error("ingestNativeLogs requires machineId");
  const startedAt = Date.now();
  const deadline = Number.isFinite(budgetMs) && budgetMs > 0 ? startedAt + budgetMs : Infinity;
  const pricing = loadPricingIndex(ledgerDb);
  const writer = createEventWriter(ledgerDb);
  const quotaWriter = createQuotaWriter(ledgerDb);
  const cutoffs = getRollupCutoffs(ledgerDb, machineId);
  const resolver = await loadAccountResolver(home);
  const ctx = { db: ledgerDb, machineId, pricing, writer, quotaWriter, cutoffs, resolver };

  const stats = {
    filesTotal: 0,
    filesRead: 0,
    filesSkipped: 0,
    inserted: 0,
    merged: 0,
    errors: 0,
    complete: true,
    bySource: {},
  };

  for (const source of sources) {
    if (!source || source.enabled === false) continue;
    const adapter = source.adapter;
    if (!["claude", "codex", "antigravity", "pi", "opencode", "dsh", "copilot"].includes(adapter)) continue;
    const sourceStats = { files: 0, read: 0, skipped: 0, inserted: 0, merged: 0, errors: 0 };
    stats.bySource[source.id || adapter] = sourceStats;

    const seen = new Set();
    const files = [];
    for (const rawRoot of source.roots ?? []) {
      const root = expandHome(rawRoot, home);
      if (!root) continue;
      for (const f of await walkRoot(root, adapter)) {
        if (!seen.has(f)) {
          seen.add(f);
          files.push(f);
        }
      }
    }

    // Stat files first and sort newest first so live active sessions always ingest immediately.
    const fileInfos = [];
    for (const f of files) {
      try {
        const info = await stat(f);
        if (info.isFile()) fileInfos.push({ file: f, info });
      } catch {
        // File vanished during walk.
      }
    }
    fileInfos.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs);
    sourceStats.files = fileInfos.length;
    stats.filesTotal += fileInfos.length;

    let batchOpen = false;
    let batchCount = 0;
    const openBatch = () => {
      if (!batchOpen) {
        ledgerDb.exec("BEGIN IMMEDIATE;");
        batchOpen = true;
        batchCount = 0;
      }
    };
    const commitBatch = () => {
      if (batchOpen) {
        ledgerDb.exec("COMMIT;");
        batchOpen = false;
        batchCount = 0;
      }
    };

    try {
      for (const { file, info } of fileInfos) {
        if (Date.now() >= deadline) {
          stats.complete = false;
          break;
        }
        // Quick skip check outside write transaction to avoid holding locks on no-ops.
        const cursorKey = `native:${adapter}:${file}`;
        const prev = getCursor(ledgerDb, cursorKey);
        if (adapter === "claude" || adapter === "codex" || adapter === "pi" || adapter === "dsh" || adapter === "copilot") {
          if (prev && prev.v === NATIVE_PARSER_VERSION && String(prev.ino) === String(info.ino)
            && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
            sourceStats.skipped += 1;
            stats.filesSkipped += 1;
            continue;
          }
        } else if (adapter === "antigravity" || adapter === "opencode") {
          let wal = null;
          try { wal = await stat(`${file}-wal`); } catch { /* no WAL */ }
          const fp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}`;
          if (prev && prev.v === NATIVE_PARSER_VERSION && prev.fingerprint === fp) {
            sourceStats.skipped += 1;
            stats.filesSkipped += 1;
            continue;
          }
        }

        openBatch();
        let res;
        try {
          if (adapter === "claude") res = await ingestClaudeFile(file, info, ctx);
          else if (adapter === "codex") res = await ingestCodexFile(file, info, ctx);
          else if (adapter === "antigravity") res = await ingestAntigravityDb(file, info, ctx);
          else if (adapter === "pi") res = await ingestPiFile(file, info, ctx);
          else if (adapter === "opencode") res = await ingestOpenCodeDb(file, info, ctx);
          else if (adapter === "dsh") res = await ingestDshFile(file, info, ctx);
          else if (adapter === "copilot") res = await ingestCopilotFile(file, info, ctx);
        } catch {
          res = { skipped: false, inserted: 0, merged: 0, error: true };
        }
        if (res?.skipped) {
          sourceStats.skipped += 1;
          stats.filesSkipped += 1;
        } else {
          sourceStats.read += 1;
          stats.filesRead += 1;
          sourceStats.inserted += res?.inserted ?? 0;
          sourceStats.merged += res?.merged ?? 0;
          stats.inserted += res?.inserted ?? 0;
          stats.merged += res?.merged ?? 0;
          if (res?.error) {
            sourceStats.errors += 1;
            stats.errors += 1;
          }
        }
        batchCount += 1;
        if (batchCount >= 25) commitBatch();
      }
      commitBatch();
    } catch (err) {
      if (batchOpen) {
        try { ledgerDb.exec("ROLLBACK;"); } catch { /* ignore */ }
      }
      throw err;
    }
    if (!stats.complete) break;
  }

  return stats;
}
