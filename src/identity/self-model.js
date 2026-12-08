import { clamp, daysBetween, round } from '../core/util.js';

export function evidenceWeight(observation, now, cfg) {
  const { event } = observation;
  const age = Math.max(0, daysBetween(event.ts, now));
  const tHalfEff = cfg.tma.halfLifeDays * (1 + cfg.tma.arousalGainK * event.arousal);
  const d = Math.pow(0.5, age / tHalfEff);
  return clamp(event.salience, 0, 1) * clamp(event.reliability, 0, 1) * d;
}

/**
 * 对某个印象维度做一次完整评估。
 * 公式对应设计文档 §8.7。
 */
export function assessDimension({ dimension, observations, now, cfg, priorValue }) {
  const p = cfg.pm;
  const prior = priorValue ?? 0.5;
  const evidence = [];
  const counter = [];

  for (const observation of observations) {
    const weight = evidenceWeight(observation, now, cfg);
    const item = {
      eventId: observation.eventId,
      x: observation.x,
      weight: round(weight, 4),
      ts: observation.event.ts,
      type: observation.event.type,
    };
    // 反例必须是显式标注的，不能靠“偏离当前值”自动判定：
    // 否则持续一致的反向证据会被误当成反例，永远无法触发改写。
    if (observation.isCounter) counter.push(item);
    else evidence.push(item);
  }

  const W = evidence.reduce((s, e) => s + e.weight, 0);
  const Wc = counter.reduce((s, e) => s + e.weight, 0);
  const mu = W > 0 ? evidence.reduce((s, e) => s + e.weight * e.x, 0) / W : prior;
  const sigma = W > 0
    ? Math.sqrt(evidence.reduce((s, e) => s + e.weight * (e.x - mu) ** 2, 0) / W)
    : 0;

  const a = clamp(1 - sigma / p.sigmaRef, 0, 1);
  const c0 = 1 - Math.exp(-W / p.mHalf);
  const rho = W + Wc > 0 ? Wc / (W + Wc) : 0;
  let c = c0 * Math.pow(a, p.gamma) * (1 - p.beta * rho);

  const belowMinSample = W < p.nMin;
  if (belowMinSample) c = Math.min(c, p.cLow);
  c = clamp(c, 0, 1);

  const peakSalience = observations.reduce(
    (max, o) => Math.max(max, o.event.salience ?? 0), 0,
  );
  const baseWeight = p.w0[dimension] ?? 0.5;
  const w = baseWeight
    * (1 + p.alpha1 * peakSalience)
    * (1 + p.alpha2 * Math.log(1 + evidence.length));

  return {
    dimension,
    value: round(mu, 4),
    confidence: round(c, 4),
    weight: round(w, 4),
    consistency: round(a, 4),
    rho: round(rho, 4),
    c0: round(c0, 4),
    W: round(W, 4),
    Wc: round(Wc, 4),
    nEvidence: evidence.length,
    nCounter: counter.length,
    belowMinSample,
    evidence,
    counter,
  };
}

export function isActive(impression, cfg) {
  return Boolean(impression)
    && !impression.unstable
    && impression.status === 'active'
    && impression.confidence >= cfg.pm.cMin
    && impression.weight >= cfg.pm.wMin;
}

export function effectiveWeight(impression, cfg) {
  if (!impression) return 0;
  return impression.unstable ? impression.weight * 0.5 : impression.weight;
}

function maxImpact(events) {
  return events.reduce(
    (max, e) => Math.max(max, Math.abs(e.valence) * e.salience), 0,
  );
}

/**
 * 重写触发判定（§8.8）。返回 reason / impact / blocked。
 * 优先级：P0 > P2 > P1 > P3 > 冷却闸门 > P4 > P5。
 */
export function decideRewrite({ impression, newEvents, now, cfg, stats, scheduled = false }) {
  const p = cfg.pm;
  const impact = maxImpact(newEvents);
  const base = { impact: round(impact, 4) };

  if (newEvents.some((e) => e.type === 'conflict')) {
    return { ...base, reason: 'P0_forced_conflict' };
  }
  if (impression.auditDenied) {
    return { ...base, reason: 'P2_audit_override' };
  }

  const lastRewrite = impression.lastRewrite ? new Date(impression.lastRewrite) : null;
  const inCooldown = Boolean(lastRewrite)
    && daysBetween(lastRewrite, now) < p.cooldownDays;

  if (impact > p.thetaJump) {
    if (!inCooldown || impact > 2 * p.thetaJump) {
      return { ...base, reason: 'P1_jump' };
    }
    return { ...base, reason: null, blocked: 'cooldown' };
  }

  if ((stats?.rho ?? 0) > p.rhoMax) {
    return { ...base, reason: 'P3_review' };
  }

  if (inCooldown) {
    return { ...base, reason: null, blocked: 'cooldown' };
  }

  const deltaMu = Math.abs((stats?.value ?? impression.value) - impression.value);
  if (deltaMu > p.deltaMin && (stats?.W ?? 0) >= p.nMin) {
    return { ...base, reason: 'P4_gradual' };
  }

  if (scheduled) {
    return { ...base, reason: 'P5_scheduled' };
  }

  return { ...base, reason: null };
}

/**
 * 跳变直接采用观测聚合值，渐变走 EWMA 混合。
 * 二者必须可区分（§8.10.2 第 5 条）。
 */
export function nextValue({ reason, priorValue, observedMean, alpha }) {
  if (reason === 'P1_jump' || reason === 'P0_forced_conflict' || reason === 'P2_audit_override') {
    return observedMean;
  }
  return alpha * observedMean + (1 - alpha) * priorValue;
}

export function statusFor({ confidence, weight, unstable }, cfg) {
  if (unstable) return 'unstable';
  if (confidence >= cfg.pm.cMin && weight >= cfg.pm.wMin) return 'active';
  return 'pending';
}

export function pmSummary(impressions, cfg) {
  const active = impressions.filter((imp) => isActive(imp, cfg));
  const pending = impressions.filter((imp) => !isActive(imp, cfg));
  const fmt = (imp) => `${imp.dimension}≈${imp.value.toFixed(2)} (c=${imp.confidence.toFixed(2)}, w=${effectiveWeight(imp, cfg).toFixed(2)})`
    + (imp.counter.length ? `，含反例 ${imp.counter.length} 条` : '');

  return {
    text: active.length
      ? active.map(fmt).join('；')
      : '（暂无足够置信度的画像结论）',
    active: active.map(fmt),
    pending: pending.map((imp) => `${imp.dimension} (${imp.status})`),
  };
}

export function describeRewrite(reason) {
  const map = {
    P0_forced_conflict: 'P0 冲突强制重写',
    P1_jump: 'P1 大事件跳变',
    P2_audit_override: 'P2 校准反馈强制重写',
    P3_review: 'P3 反例超限，转人工核对',
    P4_gradual: 'P4 渐变改写',
    P5_scheduled: 'P5 周期重写',
  };
  return map[reason] ?? reason;
}
