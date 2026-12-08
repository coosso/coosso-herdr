import { spawnSync } from "node:child_process";
import { PI_SESSION_LABEL } from "./fork-target.mjs";

export default function piExtension(pi) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!/^t[0-9a-z]+$/.test(terminal ?? "")) return;
  let published;
  function publishSession(ctx) {
    const path = ctx.sessionManager.getSessionFile() ?? null;
    if (published === path) return;
    const result = spawnSync("hc", ["label", terminal, PI_SESSION_LABEL + "=" + JSON.stringify({ pid: process.pid, path })], {
      timeout: 1000, windowsHide: true, stdio: "ignore",
    });
    if (result.status === 0) published = path;
  }
  pi.on("session_start", (_event, ctx) => publishSession(ctx));
  pi.on("input", (event, ctx) => {
    if (event.source === "interactive") publishSession(ctx);
  });
}
