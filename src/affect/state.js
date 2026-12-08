import { clamp, daysBetween, round } from '../core/util.js';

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

function observe(stat, x, { coldStartTurns = 8, minAlpha = 0.02, popSigma = 0.2 } = {}) {
  if (stat.n < coldStartTurns) {
    // 冷启动阶段使用标准 Welford 在线均值与方差
    stat.n += 1;
    const delta = x - stat.mean;
    stat.mean += delta / stat.n;
    stat.m2 += delta * (x - stat.mean);
    if (stat.n > 1) {
      stat.sigma = Math.sqrt(stat.m2 / (stat.n - 1));
    }
    return stat;
  }

  // 冷启动后：Winsorize 极端离群值（截断在 ±2.5σ），并用保底学习率缓慢滑动，避免千轮后冻结
  const effectiveSigma = Math.max(stat.sigma ?? 0, Math.min(0.15, popSigma * 0.5), 0.12);
  const maxDev = 2.5 * effectiveSigma;
  const winsorized = clamp(x, stat.mean - maxDev, stat.mean + maxDev);

  stat.n += 1;
  const lr = Math.max(minAlpha, Math.min(0.05, 1 / stat.n));
  const prevMean = stat.mean;
  const delta = winsorized - prevMean;
  stat.mean = prevMean + lr * delta;
  const prevVar = (stat.sigma ?? effectiveSigma) ** 2;
  const nextVar = (1 - lr) * prevVar + lr * delta * (winsorized - stat.mean);
  stat.sigma = Math.sqrt(Math.max(0, nextVar));
  stat.m2 = nextVar * Math.max(1, stat.n - 1);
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
  const coldStartTurns = cfg.asm.coldStartTurns ?? 8;
  const minAlpha = cfg.asm.baselineMinAlpha ?? 0.02;

  // 原始观测进入个体基线（每用户独立，禁止跨用户复用）
  observe(baseline.v, vad.v, { coldStartTurns, minAlpha, popSigma: cfg.asm.populationSigma.v });
  observe(baseline.a, vad.a, { coldStartTurns, minAlpha, popSigma: cfg.asm.populationSigma.a });
  observe(baseline.d, vad.d, { coldStartTurns, minAlpha, popSigma: cfg.asm.populationSigma.d });

  const active = activeBaseline(baseline, cfg);
  const alpha = cfg.asm.alpha;
  const halfLifeHours = cfg.asm?.coolingHalfLifeHours ?? 12;
  const dtHours = prev?.updatedAt ? Math.max(0, daysBetween(prev.updatedAt, now) * 24) : 0;
  const coolFactor = dtHours > 0 && halfLifeHours > 0 ? Math.pow(0.5, dtHours / halfLifeHours) : 1;

  const smooth = (key) => {
    const x = vad[key];
    if (!prev) return x;
    const cooledPrev = active[key].mean + (prev[key] - active[key].mean) * coolFactor;
    return alpha * x + (1 - alpha) * cooledPrev;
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
