export const FORK_AGENTS = {
  codex: "Codex",
  "claude-code": "Claude Code",
  pi: "Pi",
  antigravity: "Antigravity",
};

export const PI_SESSION_LABEL = "coosso.pi-session";

export function forkTarget(tab, panes) {
  const agents = panes.filter(pane => pane.tab === tab && pane.terminal && (pane.app || pane.program?.agent));
  return agents.find(pane => pane.focused) ?? agents[0] ?? null;
}
