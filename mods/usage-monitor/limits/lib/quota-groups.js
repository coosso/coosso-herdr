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

export function quotaSections(cards) {
  return [
    { label: "quotaAgentSubscriptions", cards: cards.filter((card) => !isApiQuota(card)) },
    { label: "quotaApi", cards: API_QUOTA_GROUPS.flatMap(({ id }) => cards.filter((card) => card.quotaGroup === id)) },
  ].filter((section) => section.cards.length > 0);
}
