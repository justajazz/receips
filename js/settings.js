// Settings in localStorage of this phone. A storage failure falls back to defaults instead of breaking the app.
const KEY = "receips.settings";

export const DEFAULTS = Object.freeze({
  claudeKey: "", sheetUrl: "", sheetCode: "", model: "sonnet", sendNow: true, currency: "ron", monthlyLimit: 3, demo: false,
});

export function loadSettings() {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return { ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: keep working with the values in memory.
  }
  return next;
}

export const isReady = (s) => s.demo || Boolean(s.claudeKey && s.sheetUrl && s.sheetCode);

export function mask(value) {
  return value ? `${value.slice(0, 7)}…${value.slice(-4)}` : "not set";
}
