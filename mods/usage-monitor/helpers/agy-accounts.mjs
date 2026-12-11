// Multi-account Antigravity (agy) helper for Usage Monitor.
//
// Manages local account snapshots in Herdr's private data directory (0600),
// imports saved accounts read-only from ~/.cc-switch/agy_accounts.json when
// present, queries live quota for every account (using agy's isolated
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 for inactive accounts so the OS keychain
// is never disturbed during polling), and switches the active OS keychain
// sign-in safely with read-back verification.
import { execFile, spawn } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const NOT_INSTALLED_CODE = 127;
const SERVICE = "gemini";
const ACCOUNT = "antigravity";
const GO_KEYRING_PREFIX = "go-keyring-base64:";
const WINCRED_BLOB_LIMIT = 2560;
const USAGE_SINCE = 1001011; // agy 1.1.11
const DEFAULT_QUOTA_DEADLINE_MS = 25_000;
const LOGIN_DEADLINE_MS = 180_000;
const MAX_CONCURRENT_QUERIES = 3;

const STORE_FILENAME = "agy-accounts.json";
const STASH_FILENAME = "agy-login-stash.json";
const STANDALONE_TOKEN_FILENAME = "jetski-standalone-oauth-token";
const FILE_TOKEN_FILENAME = "antigravity-oauth-token";
const DESKTOP_SCOPE_FILENAME = "credential-user-scope";
const CCSWITCH_TIER_TO_BUCKET = {
  agy_gemini_five_hour: "gemini-5h",
  agy_gemini_weekly: "gemini-weekly",
  agy_gemini_argon_weekly: "gemini-argon-wtu-weekly",
  agy_third_party_five_hour: "3p-5h",
  agy_third_party_weekly: "3p-weekly",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nowS = () => Math.floor(Date.now() / 1000);

// ---------- Credential encoding & identity ----------

export function decodeJwtClaims(idToken) {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
    if (!isObj(parsed)) return null;
    const sub = typeof parsed.sub === "string" && parsed.sub.trim() ? parsed.sub.trim() : null;
    if (!sub) return null;
    const email = typeof parsed.email === "string" && parsed.email.trim() ? parsed.email.trim() : null;
    const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : null;
    return { sub, email, name };
  } catch {
    return null;
  }
}

export function emailAccountId(email) {
  return `email:${String(email ?? "").trim().toLowerCase()}`;
}

export function refreshTokenOf(credential) {
  const token = credential?.token?.refresh_token;
  return typeof token === "string" && token.length > 0 ? token : null;
}

export function liveEmailOf(credential) {
  const direct = typeof credential?.id_token_email === "string" ? credential.id_token_email.trim() : "";
  if (direct) return direct;
  const claims = decodeJwtClaims(credential?.id_token);
  return claims?.email ?? null;
}

// agy 1.5 /logout can leave metadata without tokens (e.g. writer_id, auth_method).
export function isLoggedOutMetadata(credential) {
  if (!isObj(credential)) return false;
  if (refreshTokenOf(credential)) return false;
  const access = credential?.token?.access_token;
  if (typeof access === "string" && access.length > 0) return false;
  if (credential.token == null) return true;
  return isObj(credential.token) && Object.keys(credential.token).length === 0;
}

export function decodeKeychainValue(raw) {
  if (typeof raw !== "string") throw new Error("Invalid keychain value");
  const trimmed = raw.trim();
  let jsonText = trimmed;
  if (trimmed.startsWith(GO_KEYRING_PREFIX)) {
    const encoded = trimmed.slice(GO_KEYRING_PREFIX.length);
    if (!/^[A-Za-z0-9+/=\s]+$/.test(encoded)) {
      throw new Error("Antigravity credential is not valid base64");
    }
    jsonText = Buffer.from(encoded, "base64").toString("utf8");
  }
  const parsed = JSON.parse(jsonText);
  if (!isObj(parsed)) throw new Error("Antigravity credential is not a JSON object");
  return parsed;
}

export function encodeBase64Credential(credential) {
  const json = JSON.stringify(credential);
  return `${GO_KEYRING_PREFIX}${Buffer.from(json, "utf8").toString("base64")}`;
}

export function encodeBareCredential(credential, { maxBytes = WINCRED_BLOB_LIMIT } = {}) {
  let json = JSON.stringify(credential);
  if (maxBytes == null || Buffer.byteLength(json, "utf8") <= maxBytes) return json;
  const slim = { ...credential };
  if (typeof slim.id_token === "string") {
    const email = decodeJwtClaims(slim.id_token)?.email;
    delete slim.id_token;
    if (email && !slim.id_token_email) slim.id_token_email = email;
  }
  json = JSON.stringify(slim);
  if (Buffer.byteLength(json, "utf8") <= maxBytes) return json;
  throw new Error("Antigravity credential exceeds Windows Credential Manager size limit");
}

export function encodeKeychainValue(credential, platform = process.platform) {
  if (platform === "darwin") return encodeBase64Credential(credential);
  if (platform === "win32") return encodeBareCredential(credential, { maxBytes: WINCRED_BLOB_LIMIT });
  return encodeBareCredential(credential, { maxBytes: null });
}

export function accountLabel(acct) {
  const email = typeof acct?.email === "string" && acct.email.trim() ? acct.email.trim() : null;
  if (email) return email;
  const name = typeof acct?.name === "string" && acct.name.trim() ? acct.name.trim() : null;
  if (name) return name;
  const short = String(acct?.id ?? acct?.sub ?? "").slice(0, 6) || "account";
  return `Google (${short})`;
}

export function identifyCredential(store, credential) {
  const accounts = store?.accounts ?? {};
  const dismissed = Array.isArray(store?.dismissed) ? store.dismissed : [];
  const dismissedEmails = isObj(store?.dismissedEmails) ? store.dismissedEmails : {};

  const tokenClaims = decodeJwtClaims(credential?.id_token);
  if (tokenClaims?.sub && (Object.hasOwn(accounts, tokenClaims.sub) || dismissed.includes(tokenClaims.sub))) {
    return { ...tokenClaims, email: tokenClaims.email ?? liveEmailOf(credential) };
  }

  const rt = refreshTokenOf(credential);
  const email = liveEmailOf(credential);
  const lowerEmail = email ? email.toLowerCase() : null;

  const matched = (rt && Object.values(accounts).find((a) => refreshTokenOf(a?.credential) === rt))
    || (lowerEmail && Object.values(accounts).find((a) => typeof a?.email === "string" && a.email.toLowerCase() === lowerEmail));
  if (matched) {
    return {
      sub: matched.id,
      email: email ?? matched.email ?? null,
      name: tokenClaims?.name ?? matched.name ?? null,
    };
  }

  if (lowerEmail) {
    const dismissedEntry = Object.entries(dismissedEmails).find(([, stored]) => String(stored).toLowerCase() === lowerEmail);
    if (dismissedEntry) {
      return { sub: dismissedEntry[0], email: email ?? dismissedEntry[1], name: tokenClaims?.name ?? null };
    }
  }

  if (tokenClaims?.sub) return { ...tokenClaims, email: email ?? tokenClaims.email };
  if (email) return { sub: emailAccountId(email), email, name: null };
  return null;
}

// ---------- Platform Keychain Store ----------

function execFilePromise(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      const code = error
        ? (typeof error.code === "number" ? error.code : (error.killed ? 124 : 1))
        : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), error });
    });
  });
}

function spawnWithStdin(cmd, args, input, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    if (options.timeout > 0) {
      timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }, options.timeout);
    }
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      if (!settled) { settled = true; reject(err); }
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (!settled) { settled = true; resolve({ code: code ?? 1, stdout, stderr }); }
    });
    try {
      child.stdin.write(input, "utf8");
      child.stdin.end();
    } catch {
      // Child exited before consuming stdin.
    }
  });
}

const WIN_CRED_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HerdrWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public long LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredReadW(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWriteW([In] ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr cred);

  public static string Read(string target) {
    IntPtr ptr;
    if (!CredReadW(target, 1, 0, out ptr)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return null;
      throw new Exception("CredReadW failed: " + err);
    }
    try {
      var c = Marshal.PtrToStructure<CREDENTIAL>(ptr);
      if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return "";
      byte[] bytes = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, bytes, 0, (int)c.CredentialBlobSize);
      return Encoding.UTF8.GetString(bytes);
    } finally {
      CredFree(ptr);
    }
  }

  public static void Write(string target, string user, string value) {
    byte[] bytes = Encoding.UTF8.GetBytes(value);
    IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      var c = new CREDENTIAL {
        Type = 1,
        TargetName = target,
        UserName = user,
        CredentialBlob = blob,
        CredentialBlobSize = (uint)bytes.Length,
        Persist = 2
      };
      if (!CredWriteW(ref c, 0)) {
        throw new Exception("CredWriteW failed: " + Marshal.GetLastWin32Error());
      }
    } finally {
      Marshal.FreeHGlobal(blob);
    }
  }
}
`;

export function createSystemKeychain(platform = process.platform) {
  if (platform === "darwin") {
    return {
      supported: true,
      async read() {
        const res = await execFilePromise("/usr/bin/security", [
          "find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w",
        ], { timeout: 10_000 });
        if (res.code === 44) return null;
        if (res.code !== 0) throw new Error(`Keychain read failed (exit ${res.code})`);
        const val = res.stdout.replace(/[\r\n]+$/, "");
        return val || null;
      },
      async write(value) {
        if (!value || !/^[A-Za-z0-9+/=:-]+$/.test(value)) {
          throw new Error("Antigravity credential contains unsupported keychain characters");
        }
        const line = `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w "${value}"\n`;
        const res = line.length <= 4000
          ? await spawnWithStdin("/usr/bin/security", ["-i"], line, { timeout: 10_000 })
          : await execFilePromise("/usr/bin/security", [
            "add-generic-password", "-U", "-s", SERVICE, "-a", ACCOUNT, "-w", value,
          ], { timeout: 10_000 });
        if (res.code !== 0 || res.stderr.trim()) {
          throw new Error(`Keychain write failed (exit ${res.code})`);
        }
      },
    };
  }

  if (platform === "win32") {
    const ps = "powershell.exe";
    const target = `${SERVICE}:${ACCOUNT}`;
    return {
      supported: true,
      async read() {
        const script = `Add-Type -TypeDefinition @'\n${WIN_CRED_CS}\n'@\n$v = [HerdrWinCred]::Read('${target}')\nif ($null -eq $v) { exit 44 }\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n[Console]::Out.Write($v)`;
        const res = await execFilePromise(ps, ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000 });
        if (res.code === 44) return null;
        if (res.code !== 0) throw new Error(`Credential Manager read failed (exit ${res.code})`);
        return res.stdout || null;
      },
      async write(value) {
        const script = `Add-Type -TypeDefinition @'\n${WIN_CRED_CS}\n'@\n$v = [Console]::In.ReadToEnd()\n[HerdrWinCred]::Write('${target}', '${ACCOUNT}', $v)`;
        const res = await spawnWithStdin(ps, ["-NoProfile", "-NonInteractive", "-Command", script], value, { timeout: 15_000 });
        if (res.code !== 0) throw new Error(`Credential Manager write failed (exit ${res.code})`);
      },
    };
  }

  if (platform === "linux") {
    return {
      supported: true,
      async read() {
        const res = await execFilePromise("secret-tool", ["lookup", "service", SERVICE, "username", ACCOUNT], { timeout: 10_000 });
        if (res.code !== 0) {
          if (res.error?.code === "ENOENT") throw new Error("secret-tool is not installed");
          return null;
        }
        const val = res.stdout.replace(/[\r\n]+$/, "");
        return val || null;
      },
      async write(value) {
        const res = await spawnWithStdin("secret-tool", [
          "store", "--label=Antigravity", "service", SERVICE, "username", ACCOUNT,
        ], value, { timeout: 10_000 });
        if (res.code !== 0) throw new Error(`secret-tool write failed (exit ${res.code})`);
      },
    };
  }

  return {
    supported: false,
    async read() { return null; },
    async write() { throw new Error("Switching Antigravity accounts is not supported on this platform"); },
  };
}

// ---------- File storage ----------

async function atomicWritePrivate(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try { await chmod(tmp, 0o600); } catch { /* best effort */ }
  }
  await rename(tmp, filePath);
}

function emptyStore() {
  return { version: 1, accounts: {}, dismissed: [], dismissedEmails: {} };
}

export async function loadStore(dataDir) {
  const filePath = path.join(dataDir, STORE_FILENAME);
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!isObj(parsed)) return emptyStore();
    return {
      version: 1,
      accounts: isObj(parsed.accounts) ? parsed.accounts : {},
      dismissed: Array.isArray(parsed.dismissed) ? parsed.dismissed.filter((x) => typeof x === "string") : [],
      dismissedEmails: isObj(parsed.dismissedEmails) ? parsed.dismissedEmails : {},
    };
  } catch {
    return emptyStore();
  }
}

export async function saveStore(dataDir, store) {
  const filePath = path.join(dataDir, STORE_FILENAME);
  const snapshot = {
    version: 1,
    accounts: store.accounts ?? {},
    dismissed: store.dismissed ?? [],
    dismissedEmails: store.dismissedEmails ?? {},
  };
  await atomicWritePrivate(filePath, `${JSON.stringify(snapshot, null, 2)}\n`);
}

async function stashRawLogin(dataDir, key, raw) {
  const filePath = path.join(dataDir, STASH_FILENAME);
  let stash = { version: 1, logins: {} };
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    if (isObj(parsed) && isObj(parsed.logins)) stash = { version: 1, logins: parsed.logins };
  } catch {
    // Fresh stash file.
  }
  stash.logins[key] = { raw, savedAt: nowS() };
  await atomicWritePrivate(filePath, `${JSON.stringify(stash, null, 2)}\n`);
}

export function bucketsFromCcSwitchQuota(lastQuota) {
  if (!isObj(lastQuota) || lastQuota.success !== true || !Array.isArray(lastQuota.tiers)) return null;
  const buckets = [];
  for (const tier of lastQuota.tiers) {
    const id = CCSWITCH_TIER_TO_BUCKET[tier?.name];
    const util = Number(tier?.utilization);
    if (!id || !Number.isFinite(util)) continue;
    buckets.push({
      id,
      remaining_fraction: Math.max(0, Math.min(1, 1 - util / 100)),
      reset_time: typeof tier.resetsAt === "string" ? tier.resetsAt : null,
    });
  }
  if (buckets.length === 0) return null;
  const queriedMs = Number(lastQuota.queriedAt);
  const observedAt = Number.isFinite(queriedMs) && queriedMs > 0
    ? Math.floor(queriedMs >= 1e12 ? queriedMs / 1000 : queriedMs)
    : nowS();
  return { observedAt, buckets };
}

// Strict read-only import from ~/.cc-switch/agy_accounts.json if present.
export async function importFromCcSwitchReadOnly(store, homeDir) {
  const ccPath = path.join(homeDir, ".cc-switch", "agy_accounts.json");
  let raw;
  try {
    raw = await readFile(ccPath, "utf8");
  } catch {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!isObj(parsed?.accounts)) return false;

  let changed = false;
  const dismissedSet = new Set(store.dismissed ?? []);
  const dismissedEmailSet = new Set(
    Object.values(store.dismissedEmails ?? {}).map((e) => String(e).toLowerCase()),
  );

  for (const [subKey, entry] of Object.entries(parsed.accounts)) {
    if (!isObj(entry) || !isObj(entry.credential) || !refreshTokenOf(entry.credential)) continue;
    const id = typeof entry.sub === "string" && entry.sub.trim() ? entry.sub.trim() : subKey;
    const email = (typeof entry.email === "string" && entry.email.trim() ? entry.email.trim() : null)
      ?? liveEmailOf(entry.credential);
    const lowerEmail = email ? email.toLowerCase() : null;
    if (dismissedSet.has(id) || (lowerEmail && dismissedEmailSet.has(lowerEmail))) continue;

    const ccQuota = bucketsFromCcSwitchQuota(entry.last_quota);
    const claims = identifyCredential(store, entry.credential);
    const existingId = claims?.sub && Object.hasOwn(store.accounts, claims.sub)
      ? claims.sub
      : (Object.hasOwn(store.accounts, id) ? id : null);

    if (existingId) {
      const existing = store.accounts[existingId];
      if (!existing.email && email) { existing.email = email; changed = true; }
      if (!existing.name && typeof entry.name === "string" && entry.name.trim()) {
        existing.name = entry.name.trim();
        changed = true;
      }
      if (ccQuota && (!existing.lastQuota || ccQuota.observedAt > (existing.lastQuota.observedAt ?? 0))) {
        existing.lastQuota = ccQuota;
        changed = true;
      }
    } else {
      store.accounts[id] = {
        id,
        email,
        name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : null,
        credential: entry.credential,
        authenticatedAt: Number.isFinite(Number(entry.authenticated_at)) ? Number(entry.authenticated_at) : nowS(),
        lastQuota: ccQuota,
      };
      changed = true;
    }
  }
  return changed;
}

export function absorbLiveCredential(store, credential, { importUnknown = true, importDismissed = false } = {}) {
  if (!isObj(credential) || !refreshTokenOf(credential)) return { id: null, changed: false, dismissed: false };
  const claims = identifyCredential(store, credential);
  if (!claims?.sub) return { id: null, changed: false, dismissed: false };
  const id = claims.sub;

  if (Object.hasOwn(store.accounts, id)) {
    const existing = store.accounts[id];
    let changed = false;
    if (JSON.stringify(existing.credential) !== JSON.stringify(credential)) {
      existing.credential = credential;
      changed = true;
    }
    if (claims.email && existing.email !== claims.email) { existing.email = claims.email; changed = true; }
    if (claims.name && existing.name !== claims.name) { existing.name = claims.name; changed = true; }
    return { id, changed, dismissed: false };
  }

  const isDismissed = (store.dismissed ?? []).includes(id)
    || (claims.email && Object.values(store.dismissedEmails ?? {}).some((e) => String(e).toLowerCase() === claims.email.toLowerCase()));
  if (isDismissed && !importDismissed) {
    return { id: null, changed: false, dismissed: true, label: claims.email ?? claims.name ?? `Google (${id.slice(0, 6)})` };
  }
  if (!importUnknown) {
    return { id: null, changed: false, dismissed: false, label: claims.email ?? claims.name ?? `Google (${id.slice(0, 6)})` };
  }

  store.dismissed = (store.dismissed ?? []).filter((x) => x !== id);
  if (store.dismissedEmails) delete store.dismissedEmails[id];
  if (claims.email && store.dismissedEmails) {
    for (const [k, v] of Object.entries(store.dismissedEmails)) {
      if (String(v).toLowerCase() === claims.email.toLowerCase()) delete store.dismissedEmails[k];
    }
  }
  store.accounts[id] = {
    id,
    email: claims.email ?? null,
    name: claims.name ?? null,
    credential,
    authenticatedAt: nowS(),
    lastQuota: null,
  };
  return { id, changed: true, dismissed: false };
}

export function sortedAccounts(store) {
  return Object.values(store?.accounts ?? {}).sort((a, b) => {
    const ta = Number.isFinite(Number(a?.authenticatedAt)) ? Number(a.authenticatedAt) : 0;
    const tb = Number.isFinite(Number(b?.authenticatedAt)) ? Number(b.authenticatedAt) : 0;
    if (ta !== tb) return ta - tb;
    return accountLabel(a).localeCompare(accountLabel(b));
  });
}

// ---------- Desktop fallback sync & scope cleanup ----------

export function defaultDesktopUserDataDir(homeDir, platform = process.platform, env = process.env) {
  if (platform === "darwin") return path.join(homeDir, "Library", "Application Support", "Antigravity");
  if (platform === "win32") {
    const appdata = env.APPDATA?.trim() || path.join(homeDir, "AppData", "Roaming");
    return path.join(appdata, "Antigravity");
  }
  if (platform === "linux") {
    const xdg = env.XDG_CONFIG_HOME?.trim();
    const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(homeDir, ".config");
    return path.join(base, "Antigravity");
  }
  return null;
}

async function syncDesktopFallbackToken(homeDir, credential) {
  const filePath = path.join(homeDir, ".gemini", STANDALONE_TOKEN_FILENAME);
  try {
    await lstat(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
  await atomicWritePrivate(filePath, JSON.stringify(credential));
}

async function clearDesktopCredentialScope(desktopDir) {
  if (!desktopDir) return;
  const scopePath = path.join(desktopDir, DESKTOP_SCOPE_FILENAME);
  try {
    await unlink(scopePath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
}

// ---------- agy CLI discovery & quota querying ----------

async function isExecutable(filePath) {
  try {
    const st = await lstat(filePath);
    if (!st.isFile() && !st.isSymbolicLink()) return false;
    return true;
  } catch {
    return false;
  }
}

export async function findAgyBinary(homeDir = os.homedir(), env = process.env) {
  const explicit = env.HERDR_USAGE_AGY_BIN?.trim();
  if (explicit) {
    if (path.isAbsolute(explicit)) return (await isExecutable(explicit)) ? explicit : null;
    const which = await execFilePromise(process.platform === "win32" ? "where" : "which", [explicit], { timeout: 3000 });
    if (which.code === 0) {
      const hit = which.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (hit) return hit;
    }
  }
  const finder = process.platform === "win32" ? "where" : "which";
  const found = await execFilePromise(finder, ["agy"], { timeout: 3000 });
  if (found.code === 0) {
    const hit = found.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (hit) return hit;
  }
  const candidates = process.platform === "win32"
    ? [path.join(homeDir, ".local", "bin", "agy.exe"), path.join(homeDir, "AppData", "Local", "Programs", "agy", "agy.exe")]
    : [
      path.join(homeDir, ".local", "bin", "agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
    ];
  for (const candidate of candidates) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

function cleanAgyEnv(extra = {}) {
  const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true", ...extra };
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_GEMINI_BASE_URL;
  delete env.AGY_LLM_GATEWAY_URL;
  delete env.AGY_LLM_GATEWAY_API_KEY;
  delete env.AGY_LLM_GATEWAY_WIRE_PROTOCOL;
  delete env.AGY_LLM_GATEWAY_MODELS;
  delete env.AGY_LLM_GATEWAY_HEADERS;
  delete env.AGY_LLM_GATEWAY_CA_CERT;
  return env;
}

function parseVersionNumber(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ""));
  if (!m) return 0;
  return Number(m[1]) * 1_000_000 + Number(m[2]) * 1000 + Number(m[3]);
}

function firstJsonObject(text) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(s);
      if (isObj(parsed)) return parsed;
    } catch { /* next line */ }
  }
  return null;
}

function extractBuckets(reply) {
  const groups = reply?.command?.data?.groups;
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : []))
    .filter((b) => isObj(b) && typeof b.id === "string" && typeof b.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction))
    .map((b) => ({
      id: b.id,
      remaining_fraction: Math.max(0, Math.min(1, b.remaining_fraction)),
      reset_time: typeof b.reset_time === "string" ? b.reset_time : null,
    }));
}

async function queryAgyUsage(agyBin, { cwd, env, timeoutMs }) {
  // Prefer `agy usage --json` (fast, direct in agy 1.5+); fall back to `-p /usage --output-format json`.
  let res = await execFilePromise(agyBin, ["usage", "--json"], { cwd, env, timeout: timeoutMs });
  let reply = firstJsonObject(res.stdout);
  if (!reply && /unknown command|flag provided but not defined/i.test(`${res.stderr}\n${res.stdout}`)) {
    res = await execFilePromise(agyBin, ["-p", "/usage", "--output-format", "json"], {
      cwd,
      env: { ...env, MSYS2_ARG_CONV_EXCL: "/usage" },
      timeout: timeoutMs,
    });
    reply = firstJsonObject(res.stdout);
  }
  if (reply?.status === "SUCCESS") {
    const buckets = extractBuckets(reply);
    if (buckets.length > 0) return { ok: true, buckets };
    return { ok: false, problem: "no-limits", message: "No limits in agy's quota" };
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/sign in|not signed in|invalid_grant|unauthorized|unauthenticated/i.test(combined)) {
    return { ok: false, problem: "signed-out", message: "Sign in to agy to see its limits" };
  }
  if (res.code === 124) {
    return { ok: false, problem: "timeout", message: "No reply from agy" };
  }
  return { ok: false, problem: "failed", message: "agy could not read usage" };
}

async function queryAccountLive(agyBin, account, { isActive, timeoutMs }) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "herdr-agy-q-"));
  try {
    if (isActive) {
      const env = cleanAgyEnv();
      const result = await queryAgyUsage(agyBin, { cwd: tmpDir, env, timeoutMs });
      return { ...result, updatedCredential: null };
    }
    const cliDir = path.join(tmpDir, ".gemini", "antigravity-cli");
    await mkdir(cliDir, { recursive: true, mode: 0o700 });
    const tokenPath = path.join(cliDir, FILE_TOKEN_FILENAME);
    await writeFile(tokenPath, JSON.stringify(account.credential), { encoding: "utf8", mode: 0o600 });
    const env = cleanAgyEnv({
      HOME: tmpDir,
      ...(process.platform === "win32" ? { USERPROFILE: tmpDir } : {}),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    });
    const result = await queryAgyUsage(agyBin, { cwd: tmpDir, env, timeoutMs });
    let updatedCredential = null;
    try {
      const after = JSON.parse(await readFile(tokenPath, "utf8"));
      if (isObj(after) && refreshTokenOf(after) === refreshTokenOf(account.credential)
        && JSON.stringify(after) !== JSON.stringify(account.credential)) {
        updatedCredential = after;
      }
    } catch {
      // Token file unchanged or unreadable.
    }
    return { ...result, updatedCredential };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------- High-level operations ----------

async function readLiveKeychainLogin(keychain) {
  if (!keychain?.supported) return { raw: null, credential: null, unrecognized: false };
  try {
    const raw = await keychain.read();
    if (!raw) return { raw: null, credential: null, unrecognized: false };
    const decoded = decodeKeychainValue(raw);
    if (isLoggedOutMetadata(decoded)) return { raw: null, credential: null, unrecognized: false };
    if (!refreshTokenOf(decoded)) return { raw, credential: null, unrecognized: true };
    return { raw, credential: decoded, unrecognized: false };
  } catch {
    return { raw: null, credential: null, unrecognized: false };
  }
}

export async function syncAccountsState(dataDir, homeDir, { keychain = createSystemKeychain() } = {}) {
  const store = await loadStore(dataDir);
  let changed = await importFromCcSwitchReadOnly(store, homeDir);
  const live = await readLiveKeychainLogin(keychain);
  let activeAccountId = null;
  let uncollectedLogin = null;

  if (live.credential) {
    const absorbed = absorbLiveCredential(store, live.credential, { importUnknown: true, importDismissed: false });
    activeAccountId = absorbed.id;
    if (absorbed.changed) changed = true;
    if (absorbed.dismissed && absorbed.label) uncollectedLogin = absorbed.label;
  }

  if (changed) await saveStore(dataDir, store);
  return { store, activeAccountId, uncollectedLogin, live, canSwitch: Boolean(keychain?.supported) };
}

function publicAccountInfo(acct, activeAccountId) {
  return {
    id: acct.id,
    email: acct.email ?? null,
    name: acct.name ?? null,
    label: accountLabel(acct),
    active: acct.id === activeAccountId,
    authenticatedAt: acct.authenticatedAt ?? null,
    lastQuota: acct.lastQuota ?? null,
  };
}

export async function listAccounts(dataDir, homeDir, deps = {}) {
  const { store, activeAccountId, uncollectedLogin, canSwitch } = await syncAccountsState(dataDir, homeDir, deps);
  return {
    ok: true,
    canSwitch,
    activeAccountId,
    uncollectedLogin,
    accounts: sortedAccounts(store).map((a) => publicAccountInfo(a, activeAccountId)),
  };
}

export async function switchAccount(dataDir, homeDir, targetId, {
  keychain = createSystemKeychain(),
  platform = process.platform,
  desktopDir = defaultDesktopUserDataDir(homeDir, platform),
} = {}) {
  if (!keychain?.supported) {
    return { ok: false, error: "Switching Antigravity accounts is not supported on this platform" };
  }
  const store = await loadStore(dataDir);
  await importFromCcSwitchReadOnly(store, homeDir);

  const target = store.accounts[targetId];
  if (!target || !isObj(target.credential) || !refreshTokenOf(target.credential)) {
    return { ok: false, error: "Account not found" };
  }

  // Always preserve the currently signed-in keychain login before overwriting it.
  const live = await readLiveKeychainLogin(keychain);
  let currentId = null;
  if (live.credential) {
    const absorbed = absorbLiveCredential(store, live.credential, { importUnknown: true, importDismissed: false });
    currentId = absorbed.id;
    if (absorbed.dismissed && live.raw) {
      const claims = identifyCredential(store, live.credential);
      await stashRawLogin(dataDir, claims?.sub ?? "unrecognized", live.raw);
    }
  } else if (live.unrecognized && live.raw) {
    await stashRawLogin(dataDir, "unrecognized", live.raw);
  }
  await saveStore(dataDir, store);

  if (currentId !== targetId) {
    const encoded = encodeKeychainValue(target.credential, platform);
    await keychain.write(encoded);

    // Read-back verification (2 attempts) to ensure the keychain reflects the target login.
    const expectedRt = refreshTokenOf(target.credential);
    let verified = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const check = await readLiveKeychainLogin(keychain);
      if (check.credential && refreshTokenOf(check.credential) === expectedRt) {
        verified = check.credential;
        break;
      }
    }
    if (!verified) {
      return { ok: false, error: "Keychain write completed, but could not verify the active Antigravity account" };
    }
  }

  const effectiveCred = store.accounts[targetId].credential;
  await syncDesktopFallbackToken(homeDir, effectiveCred);
  await clearDesktopCredentialScope(desktopDir);

  return {
    ok: true,
    activeAccountId: targetId,
    label: accountLabel(target),
    email: target.email ?? null,
    accounts: sortedAccounts(store).map((a) => publicAccountInfo(a, targetId)),
  };
}

export async function removeAccount(dataDir, homeDir, accountId, deps = {}) {
  const store = await loadStore(dataDir);
  await importFromCcSwitchReadOnly(store, homeDir);
  const removed = store.accounts[accountId];
  if (!removed) return { ok: false, error: "Account not found" };
  delete store.accounts[accountId];
  if (!store.dismissed.includes(accountId)) store.dismissed.push(accountId);
  if (removed.email) store.dismissedEmails[accountId] = removed.email;
  await saveStore(dataDir, store);
  const status = await listAccounts(dataDir, homeDir, deps);
  return { ...status, removedId: accountId };
}

export async function importCurrentAccount(dataDir, homeDir, { keychain = createSystemKeychain() } = {}) {
  if (!keychain?.supported) return { ok: false, error: "Keychain is not supported on this platform" };
  const store = await loadStore(dataDir);
  await importFromCcSwitchReadOnly(store, homeDir);
  const live = await readLiveKeychainLogin(keychain);
  if (!live.credential) return { ok: false, error: "Antigravity is not signed in" };
  const absorbed = absorbLiveCredential(store, live.credential, { importUnknown: true, importDismissed: true });
  if (!absorbed.id) return { ok: false, error: "Could not identify the current Antigravity sign-in" };
  await saveStore(dataDir, store);
  return {
    ok: true,
    activeAccountId: absorbed.id,
    importedId: absorbed.id,
    label: accountLabel(store.accounts[absorbed.id]),
    accounts: sortedAccounts(store).map((a) => publicAccountInfo(a, absorbed.id)),
  };
}

export async function addAccountViaLogin(dataDir, homeDir, {
  keychain = createSystemKeychain(),
  agyBin = null,
  timeoutMs = LOGIN_DEADLINE_MS,
} = {}) {
  const bin = agyBin ?? await findAgyBinary(homeDir);
  if (!bin) return { ok: false, error: "Antigravity CLI (agy) is not installed" };

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "herdr-agy-login-"));
  try {
    const cliDir = path.join(tmpDir, ".gemini", "antigravity-cli");
    await mkdir(cliDir, { recursive: true, mode: 0o700 });
    const tokenPath = path.join(cliDir, FILE_TOKEN_FILENAME);
    const env = cleanAgyEnv({
      HOME: tmpDir,
      ...(process.platform === "win32" ? { USERPROFILE: tmpDir } : {}),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    });

    const loginRes = await execFilePromise(bin, ["login"], { cwd: tmpDir, env, timeout: timeoutMs });
    if (loginRes.code !== 0) {
      if (loginRes.code === 124) return { ok: false, error: "Sign-in timed out" };
      return { ok: false, error: "Antigravity sign-in was cancelled or failed" };
    }

    let credential;
    try {
      credential = JSON.parse(await readFile(tokenPath, "utf8"));
    } catch {
      return { ok: false, error: "Sign-in completed, but no credential was written" };
    }
    if (!isObj(credential) || !refreshTokenOf(credential)) {
      return { ok: false, error: "Sign-in completed, but the credential has no refresh token" };
    }

    const store = await loadStore(dataDir);
    await importFromCcSwitchReadOnly(store, homeDir);
    const absorbed = absorbLiveCredential(store, credential, { importUnknown: true, importDismissed: true });
    if (!absorbed.id) return { ok: false, error: "Could not identify the signed-in Google account" };

    // Fetch its initial quota using the already-populated isolated temp home.
    const initialQuota = await queryAgyUsage(bin, { cwd: tmpDir, env, timeoutMs: DEFAULT_QUOTA_DEADLINE_MS });
    if (initialQuota.ok) {
      store.accounts[absorbed.id].lastQuota = { observedAt: nowS(), buckets: initialQuota.buckets };
    }
    await saveStore(dataDir, store);

    const status = await listAccounts(dataDir, homeDir, { keychain });
    return {
      ...status,
      added: publicAccountInfo(store.accounts[absorbed.id], status.activeAccountId),
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function fetchAllQuotas(dataDir, homeDir, {
  keychain = createSystemKeychain(),
  agyBin = null,
  deadlineMs = Number(process.env.HERDR_USAGE_AGY_DEADLINE_S) > 0
    ? Number(process.env.HERDR_USAGE_AGY_DEADLINE_S) * 1000
    : DEFAULT_QUOTA_DEADLINE_MS,
} = {}) {
  const bin = agyBin ?? await findAgyBinary(homeDir);
  if (!bin) return { exitCode: NOT_INSTALLED_CODE, payload: null };

  const ver = await execFilePromise(bin, ["--version"], { timeout: 5000 });
  if (ver.code !== 0) return { exitCode: 0, payload: { problem: "unreachable" } };
  if (parseVersionNumber(ver.stdout) < USAGE_SINCE) return { exitCode: 0, payload: { problem: "old-version" } };

  const { store, activeAccountId, uncollectedLogin, canSwitch } = await syncAccountsState(dataDir, homeDir, { keychain });
  const list = sortedAccounts(store);

  // No saved accounts and no active login: fall back to direct agy query (handles ADC / env file auth).
  if (list.length === 0) {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "herdr-agy-q-"));
    try {
      const direct = await queryAgyUsage(bin, { cwd: tmpDir, env: cleanAgyEnv(), timeoutMs: deadlineMs });
      if (!direct.ok) {
        return { exitCode: 0, payload: { problem: direct.problem === "signed-out" ? "signed-out" : "unreachable" } };
      }
      return {
        exitCode: 0,
        payload: {
          status: "SUCCESS",
          command: { data: { groups: [{ buckets: direct.buckets }] } },
        },
      };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  let storeDirty = false;
  const results = await mapLimited(list, MAX_CONCURRENT_QUERIES, async (account) => {
    const isActive = account.id === activeAccountId;
    const live = await queryAccountLive(bin, account, { isActive, timeoutMs: deadlineMs });
    if (live.updatedCredential) {
      store.accounts[account.id].credential = live.updatedCredential;
      storeDirty = true;
    }
    const observed = nowS();
    if (live.ok) {
      store.accounts[account.id].lastQuota = { observedAt: observed, buckets: live.buckets };
      storeDirty = true;
      return {
        id: account.id,
        email: account.email ?? null,
        name: account.name ?? null,
        label: accountLabel(account),
        active: isActive,
        status: "ok",
        cached: false,
        observedAt: observed,
        message: null,
        buckets: live.buckets,
      };
    }
    const saved = account.lastQuota;
    if (saved && Array.isArray(saved.buckets) && saved.buckets.length > 0) {
      return {
        id: account.id,
        email: account.email ?? null,
        name: account.name ?? null,
        label: accountLabel(account),
        active: isActive,
        status: "ok",
        cached: true,
        observedAt: saved.observedAt ?? observed,
        message: live.message ?? null,
        buckets: saved.buckets,
      };
    }
    return {
      id: account.id,
      email: account.email ?? null,
      name: account.name ?? null,
      label: accountLabel(account),
      active: isActive,
      status: live.problem === "signed-out" ? "unavailable" : "error",
      cached: false,
      observedAt: observed,
      message: live.message ?? "agy could not read usage",
      buckets: [],
    };
  });

  if (storeDirty) await saveStore(dataDir, store);

  return {
    exitCode: 0,
    payload: {
      multiAccount: true,
      activeAccountId,
      uncollectedLogin,
      canSwitch,
      accounts: results,
    },
  };
}

// ---------- CLI entry point ----------

async function main() {
  const [action, dataDir, homeDir, arg1] = process.argv.slice(2);
  if (!action || !dataDir || !homeDir) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: "Usage: agy-accounts.mjs <action> <dataDir> <homeDir> [arg]" })}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    if (action === "quota") {
      const { exitCode, payload } = await fetchAllQuotas(dataDir, homeDir);
      if (payload != null) process.stdout.write(`${JSON.stringify(payload)}\n`);
      process.exitCode = exitCode;
      return;
    }
    if (action === "list") {
      const res = await listAccounts(dataDir, homeDir);
      process.stdout.write(`${JSON.stringify(res)}\n`);
      return;
    }
    if (action === "switch") {
      if (!arg1) throw new Error("Missing account id");
      const res = await switchAccount(dataDir, homeDir, arg1);
      process.stdout.write(`${JSON.stringify(res)}\n`);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (action === "add") {
      const res = await addAccountViaLogin(dataDir, homeDir);
      process.stdout.write(`${JSON.stringify(res)}\n`);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (action === "remove") {
      if (!arg1) throw new Error("Missing account id");
      const res = await removeAccount(dataDir, homeDir, arg1);
      process.stdout.write(`${JSON.stringify(res)}\n`);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (action === "import-current") {
      const res = await importCurrentAccount(dataDir, homeDir);
      process.stdout.write(`${JSON.stringify(res)}\n`);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    throw new Error(`Unknown action: ${action}`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(err?.message ?? err) })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
