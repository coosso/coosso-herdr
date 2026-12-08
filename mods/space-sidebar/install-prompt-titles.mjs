import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hook = new URL("./publish-prompt-title.mjs", import.meta.url);
const path = fileURLToPath(hook);
const quote = (arg) => process.platform === "win32"
  ? `"${arg.replaceAll("\\", "/")}"`
  : `'${arg.replaceAll("'", `'"'"'`)}'`;
const handler = (app) => ({ type: "command", command: `node ${quote(path)} ${app}`, timeout: 4 });
const home = homedir();

function save(file, content) {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}`;
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function config(file) {
  const content = existsSync(file) ? JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : {};
  if (!content || typeof content !== "object" || Array.isArray(content)) throw new Error(`Expected an object in ${file}`);
  return content;
}

function registerSubmitHook(file, app) {
  const current = config(file);
  current.hooks ??= {};
  const groups = current.hooks.UserPromptSubmit ??= [];
  const entry = handler(app);
  if (groups.some((group) => group?.hooks?.some?.((item) => item.command === entry.command))) return;
  groups.push({ hooks: [entry] });
  save(file, `${JSON.stringify(current, null, 2)}\n`);
}

const claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
if (existsSync(claude)) {
  registerSubmitHook(join(claude, "settings.json"), "claude-code");
  console.log("Configured Claude Code prompt titles.");
}
const google = join(home, ".gemini", "config");
if (existsSync(join(home, ".gemini", "antigravity-cli"))) {
  const file = join(google, "hooks.json");
  const current = config(file);
  current["coosso-herdr-prompt-title"] = { PreInvocation: [handler("antigravity")] };
  save(file, `${JSON.stringify(current, null, 2)}\n`);
  console.log("Configured Antigravity prompt titles.");
}
const pi = process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
if (existsSync(pi)) {
  const file = join(pi, "extensions", "coosso-herdr-prompt-title.ts");
  save(file, `export { default } from ${JSON.stringify(path.replaceAll("\\", "/"))};\n`);
  console.log("Configured Pi prompt titles.");
}
