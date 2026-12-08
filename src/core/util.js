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

function charTokenWeight(codePoint) {
  return codePoint <= 0x7f ? 0.25 : 1.05;
}

export function tokenEstimate(text, _charsPerToken = null) {
  const s = String(text ?? '');
  if (!s) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of s) {
    if (ch.codePointAt(0) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(nonAscii * 1.05 + ascii / 4);
}

export function truncateToTokens(text, tokenBudget, _charsPerToken = null) {
  const s = String(text ?? '');
  const budget = Math.max(0, Math.floor(Number(tokenBudget) || 0));
  if (budget === 0 || !s) return '';
  if (tokenEstimate(s) <= budget) return s;

  const ellipsis = budget >= 2 ? '…' : '.';
  const ellipsisWeight = ellipsis === '…' ? 1.05 : 0.25;
  let weight = 0;
  let out = '';
  for (const ch of s) {
    const w = charTokenWeight(ch.codePointAt(0));
    if (Math.ceil(weight + w + ellipsisWeight - 1e-9) > budget) break;
    out += ch;
    weight += w;
  }
  let result = `${out}${ellipsis}`;
  while (result.length > 0 && tokenEstimate(result) > budget) {
    const chars = Array.from(out);
    if (!chars.length) return '';
    chars.pop();
    out = chars.join('');
    result = `${out}${ellipsis}`;
  }
  return result;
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
