import { makeWindow, okReport, unavailableReport } from "./report.js";

const MESSAGES = {
  "invalid-key": "API key rejected",
  "api-error": "Couldn't read account balance",
};

export function parseApiQuota(text, now, provider, plan) {
  let result;
  try { result = JSON.parse(text); } catch { result = null; }
  const source = `${provider} API`;
  const keySource = ["saved", "environment"].includes(result?.keySource) ? result.keySource : null;
  if (plan && Array.isArray(result?.windows) && result.windows.length) {
    return { ...okReport(source, now, result.windows.map(makeWindow)), keySource };
  }
  if (!plan && Array.isArray(result?.balances) && result.balances.length) {
    const valueLabel = ["quotaKeyBudget", "quotaKeyUsed"].includes(result.valueLabel) ? result.valueLabel : "accountBalance";
    return { ...okReport(source, now, []), keySource, balance: result.balances.join(" · "), valueLabel };
  }
  const issue = Object.hasOwn(MESSAGES, result?.issue) ? result.issue : "api-error";
  const message = plan && issue === "api-error" ? "Couldn't read API plan usage" : MESSAGES[issue];
  return { ...unavailableReport(source, message, now), keySource, issue };
}
