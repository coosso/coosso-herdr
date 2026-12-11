// Resolves per-account identities for Claude Code, Codex, and Antigravity (AGY)
// from local read-only metadata and logs (never reading or logging secrets).
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function cleanEmail(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  return EMAIL_RE.test(s) ? s : "";
}

export function shortAccountLabel(accountId) {
  const s = String(accountId ?? "").trim();
  const colon = s.indexOf(":");
  if (colon < 0) return "";
  const ident = s.slice(colon + 1);
  const at = ident.indexOf("@");
  return at > 0 ? ident.slice(0, at) : ident;
}

export function accountEmailOf(accountId) {
  const s = String(accountId ?? "").trim();
  const colon = s.indexOf(":");
  if (colon < 0) return "";
  const ident = s.slice(colon + 1);
  return EMAIL_RE.test(ident) ? ident : "";
}

async function loadClaudeAccountMap(home) {
  const uuidToEmail = new Map();
  let currentEmail = "";
  let currentUuid = "";

  const readClaudeJson = async (filePath) => {
    try {
      const obj = JSON.parse(await readFile(filePath, "utf8"));
      const oa = obj?.oauthAccount;
      if (oa && typeof oa === "object") {
        const uuid = String(oa.accountUuid || "").trim();
        const email = cleanEmail(oa.emailAddress);
        if (uuid && email) uuidToEmail.set(uuid, email);
        return { uuid, email };
      }
    } catch {
      // Optional file.
    }
    return { uuid: "", email: "" };
  };

  const primary = await readClaudeJson(path.join(home, ".claude.json"));
  currentEmail = primary.email;
  currentUuid = primary.uuid;

  const switcherDir = path.join(home, ".claude-switcher", "accounts");
  try {
    const entries = await readdir(switcherDir, { withFileTypes: true });
    for (const ent of entries) {
      const base = path.join(switcherDir, ent.name);
      if (ent.isFile() && ent.name.endsWith(".json")) {
        await readClaudeJson(base);
      } else if (ent.isDirectory()) {
        for (const candidate of [".claude.json", "claude.json", "account.json"]) {
          await readClaudeJson(path.join(base, candidate));
        }
      }
    }
  } catch {
    // No switcher installed.
  }

  return { uuidToEmail, currentEmail, currentUuid };
}

async function loadCodexAccountMap(home) {
  const idToEmail = new Map();
  let currentAccountId = "";
  let currentEmail = "";

  try {
    const raw = JSON.parse(await readFile(path.join(home, ".codex", "auth.json"), "utf8"));
    const aid = String(raw?.tokens?.account_id || "").trim();
    const jwt = String(raw?.tokens?.id_token || "");
    let email = "";
    const parts = jwt.split(".");
    if (parts.length >= 2) {
      try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        email = cleanEmail(payload?.email);
      } catch {
        // Ignore malformed JWT payload.
      }
    }
    if (aid && email) idToEmail.set(aid, email);
    currentAccountId = aid;
    currentEmail = email;
  } catch {
    // No Codex auth file.
  }

  return { idToEmail, currentAccountId, currentEmail };
}

const FILE_YEAR_RE = /(?:^|[-_])(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/;
const GLOG_LINE_RE = /^[IWEF](\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/;
const AGY_AUTH_RE = /(?:applyAuthResult:\s*email=|authenticated successfully as\s+)([^\s,;]+)/i;
const AGY_CONV_RE = /(?:cascade_id[:=]"?|for conversation\s+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function parseGlogNaiveUtcMs(line, fallbackYear) {
  const m = GLOG_LINE_RE.exec(line);
  if (!m) return null;
  const month = Number(m[1]) - 1;
  const day = Number(m[2]);
  const hour = Number(m[3]);
  const min = Number(m[4]);
  const sec = Number(m[5]);
  const ms = m[6] ? Math.floor(Number(m[6].slice(0, 3).padEnd(3, "0"))) : 0;
  const utc = Date.UTC(fallbackYear, month, day, hour, min, sec, ms);
  return Number.isNaN(utc) ? null : utc;
}

function parseGlogLocalMs(line, fallbackYear, fallbackMs) {
  const m = GLOG_LINE_RE.exec(line);
  if (!m) return fallbackMs;
  const month = Number(m[1]) - 1;
  const day = Number(m[2]);
  const hour = Number(m[3]);
  const min = Number(m[4]);
  const sec = Number(m[5]);
  const ms = m[6] ? Math.floor(Number(m[6].slice(0, 3).padEnd(3, "0"))) : 0;
  const d = new Date(fallbackYear, month, day, hour, min, sec, ms);
  return Number.isNaN(d.getTime()) ? fallbackMs : d.getTime();
}

async function loadAgyAccountTimeline(home) {
  const logDirs = [
    path.join(home, ".gemini", "antigravity-cli", "log"),
    path.join(home, ".gemini", "antigravity", "log"),
  ];
  const authEvents = [];
  const convToEmail = new Map();

  for (const dir of logDirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const files = entries
      .filter((e) => e.isFile() && e.name.endsWith(".log"))
      .map((e) => path.join(dir, e.name))
      .sort();

    for (const filePath of files) {
      let info;
      try {
        info = await stat(filePath);
        if (info.size > 16 * 1024 * 1024) continue;
      } catch {
        continue;
      }
      const base = path.basename(filePath);
      const ym = FILE_YEAR_RE.exec(base);
      const fallbackYear = ym ? Number(ym[1]) : new Date(info.mtimeMs).getFullYear();
      const fallbackMs = Math.floor(info.mtimeMs);

      let text;
      try {
        text = await readFile(filePath, "utf8");
      } catch {
        continue;
      }

      const lines = text.split("\n");
      let tzShiftMs = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const naive = parseGlogNaiveUtcMs(lines[i], fallbackYear);
        if (naive !== null) {
          const diff = info.mtimeMs - naive;
          if (Math.abs(diff) <= 15 * 3600 * 1000) {
            tzShiftMs = Math.round(diff / 900_000) * 900_000;
          }
          break;
        }
      }

      let activeEmail = "";
      for (const line of lines) {
        if (!line) continue;
        const authMatch = AGY_AUTH_RE.exec(line);
        if (authMatch) {
          const email = cleanEmail(authMatch[1]);
          if (email) {
            activeEmail = email;
            let tsMs = fallbackMs;
            if (tzShiftMs !== null) {
              const naive = parseGlogNaiveUtcMs(line, fallbackYear);
              if (naive !== null) tsMs = naive + tzShiftMs;
            } else {
              tsMs = parseGlogLocalMs(line, fallbackYear, fallbackMs);
            }
            authEvents.push({ tsMs, email });
          }
          continue;
        }
        if (activeEmail) {
          const convMatch = AGY_CONV_RE.exec(line);
          if (convMatch) {
            convToEmail.set(convMatch[1], activeEmail);
          }
        }
      }
    }
  }

  authEvents.sort((a, b) => a.tsMs - b.tsMs);
  const timeline = [];
  for (const ev of authEvents) {
    const prev = timeline.at(-1);
    if (!prev || prev.email !== ev.email) timeline.push(ev);
  }

  const currentEmail = timeline.at(-1)?.email || "";
  return { timeline, convToEmail, currentEmail };
}

function lookupTimelineEmail(timeline, tsMs) {
  if (!timeline || timeline.length === 0) return "";
  if (!Number.isFinite(tsMs) || tsMs <= 0) return timeline.at(-1).email;
  let lo = 0;
  let hi = timeline.length - 1;
  let best = -1;
  const target = tsMs + 2000;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].tsMs <= target) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? timeline[best].email : timeline[0].email;
}

export async function loadAccountResolver(home = os.homedir()) {
  const [claude, codex, agy] = await Promise.all([
    loadClaudeAccountMap(home),
    loadCodexAccountMap(home),
    loadAgyAccountTimeline(home),
  ]);

  function resolveClaudeAccount(accountUuid = "", fallbackId = "claude") {
    const uuid = String(accountUuid || "").trim();
    const email = (uuid && claude.uuidToEmail.get(uuid)) || (!uuid ? claude.currentEmail : "");
    if (email) return `claude:${email}`;
    if (uuid) return `claude:${uuid.slice(0, 8)}`;
    return fallbackId || "claude";
  }

  function resolveCodexAccount(creatorAccountId = "") {
    const aid = String(creatorAccountId || "").trim();
    const email = (aid && codex.idToEmail.get(aid)) || (!aid ? codex.currentEmail : "");
    if (email) return `codex:${email}`;
    if (aid) return `codex:${aid.slice(0, 8)}`;
    return "codex";
  }

  function resolveAgyAccount({ conversationId = "", tsMs = 0 } = {}) {
    const fromTime = lookupTimelineEmail(agy.timeline, tsMs);
    const fromConv = conversationId ? agy.convToEmail.get(conversationId) : "";
    const email = fromTime || fromConv || agy.currentEmail;
    return email ? `agy:${email}` : "agy";
  }

  function resolveSnapshotAccount(accountId, harness, observedAtMs) {
    const id = String(accountId || "").trim();
    if (id.includes(":")) return id;
    if (harness === "antigravity" || id === "agy") return resolveAgyAccount({ tsMs: observedAtMs });
    if (harness === "claude" || id === "claude") return resolveClaudeAccount("", id || "claude");
    if (harness === "codex" || id === "codex") return resolveCodexAccount("");
    return id || harness || "unknown";
  }

  return {
    claude,
    codex,
    agy,
    resolveClaudeAccount,
    resolveCodexAccount,
    resolveAgyAccount,
    resolveSnapshotAccount,
  };
}

export async function loadCurrentAccountResolver(home = os.homedir()) {
  const [claude, codex] = await Promise.all([
    loadClaudeAccountMap(home),
    loadCodexAccountMap(home),
  ]);
  return {
    resolveSnapshotAccount(accountId, harness) {
      const id = String(accountId || "").trim();
      if (id.includes(":")) return id;
      if (harness === "claude" || id === "claude") return claude.currentEmail ? `claude:${claude.currentEmail}` : (id || "claude");
      if (harness === "codex" || id === "codex") return codex.currentEmail ? `codex:${codex.currentEmail}` : "codex";
      return id || harness || "unknown";
    },
  };
}
