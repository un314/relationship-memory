import { clamp, round } from '../core/util.js';

function initBaseline(cfg) {
  const { populationBaseline, populationSigma } = cfg.asm;
  const one = (key) => ({
    mean: populationBaseline[key],
    sigma: populationSigma[key],
    n: 0,
    m2: 0,
  });
  return { v: one('v'), a: one('a'), d: one('d') };
}

function observe(stat, x) {
  stat.n += 1;
  const delta = x - stat.mean;
  stat.mean += delta / stat.n;
  stat.m2 += delta * (x - stat.mean);
  if (stat.n > 1) {
    stat.sigma = Math.sqrt(stat.m2 / (stat.n - 1));
  }
  return stat;
}

function activeBaseline(baseline, cfg) {
  const warm = baseline.v.n >= cfg.asm.coldStartTurns;
  const pick = (key) => {
    const stat = baseline[key];
    if (!warm) {
      return {
        mean: cfg.asm.populationBaseline[key],
        sigma: cfg.asm.populationSigma[key],
        warm: false,
      };
    }
    return {
      mean: stat.mean,
      sigma: stat.sigma > 0.03 ? stat.sigma : cfg.asm.populationSigma[key],
      warm: true,
    };
  };
  return { v: pick('v'), a: pick('a'), d: pick('d'), warm };
}

export function fuzzyMembership(vad, cfg) {
  const s = cfg.asm.membershipSigma;
  const out = {};
  for (const [name, proto] of Object.entries(cfg.asm.prototypes)) {
    const dv = vad.v - proto.v;
    const da = vad.a - proto.a;
    const dd = (vad.d - proto.d) * 0.7;
    const dist2 = dv * dv + da * da + dd * dd;
    out[name] = round(Math.exp(-dist2 / (2 * s * s)), 4);
  }
  return out;
}

export function topEmotions(membership, limit = 2) {
  return Object.entries(membership)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, mu]) => ({ name, mu }));
}

/**
 * ASM: 用 EWMA 平滑 + 个体基线归一化，输出连续 VAD 与模糊隶属度。
 * 注意：这里只做“推断”，不表示系统有主观体验。
 */
export function updateAsm(prev, vad, now, cfg, userId) {
  const baseline = prev?.baseline ?? initBaseline(cfg);

  // 原始观测进入个体基线（每用户独立，禁止跨用户复用）
  observe(baseline.v, vad.v);
  observe(baseline.a, vad.a);
  observe(baseline.d, vad.d);

  const active = activeBaseline(baseline, cfg);
  const alpha = cfg.asm.alpha;

  const smooth = (key) => {
    const x = vad[key];
    if (!prev) return x;
    return alpha * x + (1 - alpha) * prev[key];
  };

  const v = clamp(smooth('v'), -1, 1);
  const a = clamp(smooth('a'), 0, 1);
  const d = clamp(smooth('d'), 0, 1);

  const z = {
    v: round((v - active.v.mean) / active.v.sigma, 3),
    a: round((a - active.a.mean) / active.a.sigma, 3),
    d: round((d - active.d.mean) / active.d.sigma, 3),
  };

  const membership = fuzzyMembership({ v, a, d }, cfg);
  const confidence = round(
    prev ? 0.5 * prev.confidence + 0.5 * vad.confidence : vad.confidence,
    4,
  );

  return {
    userId,
    v: round(v),
    a: round(a),
    d: round(d),
    confidence,
    updatedAt: now,
    baseline,
    n: baseline.v.n,
    lastZ: z,
    membership,
    top: topEmotions(membership),
    baselineMode: active.warm ? 'personal' : 'population',
  };
}

export function hydrateAsm(state, cfg) {
  if (!state) return state;
  const membership = state.membership ?? fuzzyMembership(state, cfg);
  return {
    ...state,
    membership,
    top: state.top ?? topEmotions(membership, 2),
  };
}

export function asmSummary(state) {
  if (!state) return '（尚无情感状态）';
  const top = state.top?.length
    ? state.top.map((e) => `${e.name} μ=${e.mu.toFixed(2)}`).join('，')
    : '中性';
  return `VAD=(${state.v.toFixed(2)}, ${state.a.toFixed(2)}, ${state.d.toFixed(2)})；推断情绪：${top}；置信度 ${state.confidence.toFixed(2)}（${state.baselineMode === 'personal' ? '个体基线' : '群体先验'}）`;
}
