export const LABEL = "coosso.latest-prompt";
export const CODEX_PROMPTS = "space-sidebar.codex-prompts";

export function promptTitle(prompt) {
  if (typeof prompt !== "string") return "";
  const text = prompt.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
  let title = "";
  let length = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (length === 48) return `${title.trimEnd()}…`;
    title += segment;
    length += 1;
  }
  return title;
}

export function titleFromHook(input, app) {
  if (app === "antigravity") {
    if (input?.hookEventName !== "PreInvocation" || (input.rootConversationId && input.rootConversationId !== input.conversationId)) return "";
    return promptTitle(input.lastUserInput);
  }
  return input?.hook_event_name === "UserPromptSubmit" ? promptTitle(input.prompt) : "";
}

export function readPromptLabel(terminal, app) {
  const raw = terminal?.labels?.[LABEL];
  if (!app || app === "codex" || typeof raw !== "string") return null;
  try {
    const data = JSON.parse(raw);
    const agent = app === "agy" ? "antigravity" : app;
    return data?.app === agent && typeof data.title === "string" && data.title && Number.isFinite(data.at) ? data : null;
  } catch {
    return null;
  }
}

export function latestTabTitles(panes, terminals, codexPrompts = {}) {
  const terminalsByAddress = new Map(terminals.map((terminal) => [terminal.address, terminal]));
  const newest = new Map();
  for (const pane of panes) {
    const label = pane.app === "codex" ? codexPrompts[pane.terminal] : readPromptLabel(terminalsByAddress.get(pane.terminal), pane.app);
    if (label && label.at > (newest.get(pane.tab)?.at ?? -Infinity)) newest.set(pane.tab, label);
  }
  return new Map([...newest].map(([tab, label]) => [tab, label.title]));
}

export function displayedTabTitle(tab, prompt) {
  return tab?.named ? tab.name : prompt ?? null;
}
