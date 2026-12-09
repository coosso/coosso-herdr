export const FORK_AGENTS = {
  codex: "Codex",
  "claude-code": "Claude Code",
  pi: "Pi",
  antigravity: "Antigravity",
};

export const PI_SESSION_LABEL = "coosso.pi-session";
export const PROMPT_LABEL = "coosso.latest-prompt";
export const FORK_APP_LABEL = "coosso.fork-app";
export const READY_STATES = ["idle", "done"];

export function forkTarget(tab, panes) {
  const agents = panes.filter(pane => pane.tab === tab && pane.terminal && (pane.app || pane.program?.agent));
  return agents.find(pane => pane.focused) ?? agents[0] ?? null;
}
