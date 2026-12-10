import { MOD } from "../../shared/mod.js";
import { parseApiQuota } from "../lib/balance.js";
import { QUOTA_GROUP } from "../lib/quota-groups.js";

function apiProvider(id, name, quotaGroup, icon, { oneColorGlyph = false } = {}) {
  const plan = quotaGroup === QUOTA_GROUP.API_PLAN;
  return {
    id, name, icon: `mods/${MOD}/logos/${icon}.svg`, quotaGroup,
    kind: plan ? "limits" : "balance",
    ...(oneColorGlyph ? { oneColorGlyph: true } : {}),
    helper: "helpers/account-balances.mjs",
    parse: (text, now) => parseApiQuota(text, now, name, plan),
  };
}

export const API_PROVIDERS = [
  apiProvider("deepseek", "DeepSeek", QUOTA_GROUP.API_MODEL, "deepseek"),
  apiProvider("openrouter", "OpenRouter", QUOTA_GROUP.API_MODEL, "openrouter"),
  apiProvider("minimax-plan", "MiniMax M Plan", QUOTA_GROUP.API_PLAN, "minimax"),
  apiProvider("zhipu-plan", "智谱 GLM Coding Plan", QUOTA_GROUP.API_PLAN, "zhipu", { oneColorGlyph: true }),
  apiProvider("kimi-plan", "Kimi Coding Plan", QUOTA_GROUP.API_PLAN, "kimi"),
];
