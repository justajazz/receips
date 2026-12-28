// Approximate spending on Claude, counted on this phone from the token counts in each answer.
const KEY = "receips.spend";

// Dollars per million tokens: [input, output, cache read]. Cache writes cost 1.25x input.
const PRICES = {
  "claude-sonnet-5-6": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-opus-5-6": [4, 20, 0.2],
};
const UNKNOWN = PRICES["claude-opus-5-6"]; // never count too little

function attemptCost(u, model) {
  const [input, output, read] = PRICES[model] ?? UNKNOWN;
  return ((u.input_tokens ?? 0) * input + (u.cache_creation_input_tokens ?? 0) * input * 1.25 +
    (u.cache_read_input_tokens ?? 0) * read + (u.output_tokens ?? 0) * output) / 1e6;
}

// After a server-side fallback, usage.iterations lists every attempt; the top level covers only the last one.
export function claudeCost(usage, model) {
  if (!usage) return 0;
  if (usage.iterations?.length) return usage.iterations.reduce((s, it) => s + attemptCost(it, it.model ?? model), 0);
  return attemptCost(usage, model);
}

export function addSpend(spend, usd, month) {
  const current = spend?.month === month ? spend : { month, usd: 0, previous: spend ? { month: spend.month, usd: spend.usd } : null };
  return { ...current, usd: current.usd + usd };
}

export function loadSpend(month) {
  let saved = null;
  try {
    saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null");
  } catch {
    // Unreadable counter: start again.
  }
  return addSpend(saved, 0, month);
}

export function recordSpend(usd, month) {
  const next = addSpend(loadSpend(month), usd, month);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the counter stays as it was.
  }
  return next;
}

export const formatUsd = (usd) => (usd > 0 && usd < 0.005 ? "< $0.01" : `$${usd.toFixed(2)}`);
