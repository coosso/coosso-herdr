import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const agent = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const extensions = join(agent, "extensions");
const file = join(extensions, "coosso-herdr-session-fork.ts");
const modulePath = fileURLToPath(new URL("./pi-session.mjs", import.meta.url)).replaceAll("\\", "/");
const content = [
  'import { existsSync } from "node:fs";',
  'import { pathToFileURL } from "node:url";',
  "const path = " + JSON.stringify(modulePath) + ";",
  "export default async function (pi) {",
  "  if (!existsSync(path)) return;",
  "  const { default: forkExtension } = await import(pathToFileURL(path).href);",
  "  forkExtension(pi);",
  "}",
  "",
].join("\n");

if (!existsSync(file) || readFileSync(file, "utf8") !== content) {
  mkdirSync(extensions, { recursive: true });
  const temporary = file + "." + randomUUID();
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
console.log("Configured the Session Fork extension for Pi.");
