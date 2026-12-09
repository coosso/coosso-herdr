import test from "node:test";
import assert from "node:assert/strict";
import { modelDisplayName, prettyModelName } from "../shared/i18n.js";

test("prettyModelName: model ids read as names", () => {
  const cases = {
    "claude-opus-5-5": "Claude Opus 5.5",
    "claude-opus-4-6-thinking": "Claude Opus 4.6 Thinking",
    "claude-sonnet-5": "Claude Sonnet 5",
    "gpt-6.2-sol": "GPT-6.2 Sol",
    "gpt-5.4-mini": "GPT-5.4 Mini",
    "gemini-4-neon-xhigh": "Gemini 4 Neon XHigh",
    "deepseek-v4-flash-0731": "DeepSeek V4 Flash 0731",
    "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
    "MiniMax-M2.7": "MiniMax M2.7",
    "minimax/minimax-m3.1-flash:free": "MiniMax M3.1 Flash Free",
    "kimi-k2.6": "Kimi K2.6",
    "glm-5.3-flash": "GLM 5.3 Flash",
    "qwen3.8-flash": "Qwen3.8 Flash",
    "hy4-preview": "HY4 Preview",
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(prettyModelName(raw), want, raw);
});

test("modelDisplayName keeps Other localized and passes empties through", () => {
  assert.equal(modelDisplayName("Other", "zh"), "其他");
  assert.equal(prettyModelName(""), "");
  assert.equal(prettyModelName(undefined), "");
});
