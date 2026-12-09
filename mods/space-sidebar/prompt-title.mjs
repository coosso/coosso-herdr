export const LABEL = "coosso.latest-prompt";
export const FORK_APP_LABEL = "coosso.fork-app";
export const CODEX_PROMPTS = "space-sidebar.codex-prompts";

export function promptReading(prompt, at) {
  if (typeof prompt !== "string") return null;
  const text = prompt.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  let title = "";
  let preview = "";
  let length = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (length === 1024) break;
    if (length < 48) title += segment;
    preview += segment;
    length += 1;
  }
  return { title: length > 48 ? `${title.trimEnd()}…` : title, preview, at };
}

export function promptFromHook(input, app) {
  if (app === "antigravity") {
    if (input?.hookEventName !== "PreInvocation" || (input.rootConversationId && input.rootConversationId !== input.conversationId)) return "";
    return input.lastUserInput;
  }
  return input?.hook_event_name === "UserPromptSubmit" ? input.prompt : "";
}

export function pendingForkApp(pane, terminal) {
  if (pane?.app || !terminal || (terminal.state && terminal.state !== "live") || terminal.turn > 0) return null;
  const app = terminal.labels?.[FORK_APP_LABEL];
  return typeof app === "string" && app ? app : null;
}

export function readPromptLabel(terminal, app, { allowCodex = false } = {}) {
  const raw = terminal?.labels?.[LABEL];
  if (!app || (!allowCodex && app === "codex") || typeof raw !== "string") return null;
  try {
    const data = JSON.parse(raw);
    const agent = app === "agy" ? "antigravity" : app;
    return data?.app === agent && typeof data.title === "string" && data.title && Number.isFinite(data.at) ? data : null;
  } catch {
    return null;
  }
}

export function promptForPane(pane, terminal, codexPrompts) {
  if (pane.app === "codex") return codexPrompts[pane.terminal] ?? readPromptLabel(terminal, "codex", { allowCodex: true });
  if (pane.app) return readPromptLabel(terminal, pane.app);
  const pending = pendingForkApp(pane, terminal);
  return pending ? readPromptLabel(terminal, pending, { allowCodex: true }) : null;
}

export function latestTabPrompts(panes, terminals, codexPrompts = {}) {
  const terminalsByAddress = new Map(terminals.map((terminal) => [terminal.address, terminal]));
  const newest = new Map();
  for (const pane of panes) {
    const label = promptForPane(pane, terminalsByAddress.get(pane.terminal), codexPrompts);
    if (label && label.at > (newest.get(pane.tab)?.at ?? -Infinity)) newest.set(pane.tab, label);
  }
  return newest;
}

export function displayedTabTitle(tab, prompt) {
  return tab?.named ? tab.name : prompt ?? null;
}
