import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LABEL, promptFromHook, promptReading, readPromptLabel } from "./prompt-title.mjs";

export function publishPrompt(app, message) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!/^t[0-9a-z]+$/.test(terminal ?? "")) return;
  const reading = promptReading(message, Date.now());
  if (!reading) return;
  const options = { encoding: "utf8", timeout: 1000, windowsHide: true };
  if (app === "antigravity") {
    // PreInvocation also fires on subsequent tool steps for the same input.
    const current = spawnSync("hc", ["get", terminal], options);
    if (current.status === 0 && readPromptLabel(JSON.parse(current.stdout), app)?.preview === reading.preview) return;
  }
  spawnSync("hc", ["label", terminal, `${LABEL}=${JSON.stringify({ app, ...reading })}`], { ...options, stdio: "ignore" });
}

// Pi's extension loader imports this module. Its interactive input event excludes agent replies.
export default function piExtension(pi) {
  pi.on("input", (event) => {
    if (event.source === "interactive") publishPrompt("pi", event.text);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = process.argv[2];
  try {
    if (process.env.HC_TERMINAL_ID && ["claude-code", "antigravity"].includes(app)) {
      const input = JSON.parse(readFileSync(0, "utf8"));
      publishPrompt(app, promptFromHook(input, app));
    }
  } catch {
    // A title update must never interfere with sending the prompt.
  }
  if (app === "antigravity") console.log("{}");
}
