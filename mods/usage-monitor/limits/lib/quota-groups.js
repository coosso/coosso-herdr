import { byOrder, sectionOrder } from "./prefs.js";

export const QUOTA_GROUP = {
  API_PLAN: "api-plan",
  API_MODEL: "api-model",
};

export const API_QUOTA_GROUPS = [
  { id: QUOTA_GROUP.API_MODEL, label: "quotaApiPayAsYouGo" },
  { id: QUOTA_GROUP.API_PLAN, label: "quotaApiSubscriptions" },
];

export function isApiQuota(item) {
  return API_QUOTA_GROUPS.some(({ id }) => id === item.quotaGroup);
}

// Agent subscriptions and API keys, each in the order set in Settings, the
// two blocks in their chosen order too.
export function quotaSections(cards, prefs = null) {
  const ordered = (list) => byOrder(list, prefs?.order, (card) => card.providerId);
  const sections = {
    agents: { id: "agents", label: "quotaAgentSubscriptions", cards: ordered(cards.filter((card) => !isApiQuota(card))) },
    api: { id: "api", label: "quotaApi", cards: ordered(API_QUOTA_GROUPS.flatMap(({ id }) => cards.filter((card) => card.quotaGroup === id))) },
  };
  return sectionOrder(prefs).map((id) => sections[id]).filter((section) => section.cards.length > 0);
}
