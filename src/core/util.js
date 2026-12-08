export const DAY_MS = 86_400_000;

export function clamp(x, lo = 0, hi = 1) {
  return Math.min(hi, Math.max(lo, x));
}

export function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

export function iso(d = new Date()) {
  return toDate(d).toISOString();
}

export function daysBetween(from, to) {
  return (toDate(to).getTime() - toDate(from).getTime()) / DAY_MS;
}

export function round(x, digits = 4) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

export function jparse(text, fallback) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function jstr(value) {
  return JSON.stringify(value ?? null);
}

export function tokenEstimate(text, charsPerToken = 1.6) {
  return Math.ceil(String(text ?? '').length / charsPerToken);
}

export function truncateToTokens(text, tokenBudget, charsPerToken = 1.6) {
  const maxChars = Math.max(0, Math.floor(tokenBudget * charsPerToken));
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function mean(nums) {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function stddev(nums) {
  if (nums.length < 2) return 0;
  const m = mean(nums);
  return Math.sqrt(nums.reduce((acc, x) => acc + (x - m) ** 2, 0) / nums.length);
}

export function resolveScopeUserId(userId = 'default', agentId = 'default') {
  const uid = userId || 'default';
  if (!agentId || agentId === 'default') return uid;
  return `agent:${agentId}::${uid}`;
}
