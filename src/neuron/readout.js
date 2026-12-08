import { clamp, round } from '../core/util.js';

/**
 * 读出层（骨架版）：把神经元网络状态压成少量可解释量。
 * 明确边界：这是群体放电的统计读出，不是「它在感受什么」。
 */
export function readInteroception(brain) {
  const snapshot = brain.snapshot();
  const rates = snapshot.regions.map((region) => region.rateHz);
  const mean = rates.reduce((acc, value) => acc + value, 0) / Math.max(1, rates.length);
  const variance = rates.reduce((acc, value) => acc + (value - mean) ** 2, 0) / Math.max(1, rates.length);
  // 脑区活动越不均衡，读出越不可靠；粗代理，后续换成真实的不确定度
  const dispersion = mean > 1e-6 ? Math.sqrt(variance) / mean : 0;

  const modulators = Object.fromEntries(
    snapshot.modulators.map((item) => [item.name, item.value]),
  );
  const activeRegions = [...snapshot.regions]
    .sort((left, right) => right.rateHz - left.rateHz)
    .slice(0, 3)
    .map((region) => ({ name: region.name, label: region.label, rateHz: region.rateHz }));

  return {
    v: snapshot.affective.v,
    a: snapshot.affective.a,
    d: snapshot.affective.d,
    uncertainty: round(clamp(dispersion / 1.5, 0, 1), 3),
    sigma: snapshot.criticality.sigma,
    spikes: snapshot.lastTickSpikes,
    tick: snapshot.tick,
    activeRegions,
    modulators: {
      norepinephrine: modulators.norepinephrine ?? 0,
      cortisol: modulators.cortisol ?? 0,
      dopamine: modulators.dopamine ?? 0,
      oxytocin: modulators.oxytocin ?? 0,
      serotonin: modulators.serotonin ?? 0,
      acetylcholine: modulators.acetylcholine ?? 0,
    },
  };
}

/** 注入卡里的一行：给模型看的低层偏置，禁止直述。 */
export function interoceptionText(interoception) {
  if (!interoception) return '';
  const tone = interoception.v > 0.15 ? '偏正' : interoception.v < -0.15 ? '偏负' : '中性';
  const tension = interoception.a > 0.7 ? '高唤醒' : interoception.a < 0.35 ? '低唤醒' : '中等唤醒';
  const focus = interoception.activeRegions.slice(0, 2).map((region) => region.label).join('、');
  return `【内部偏置】效价 ${interoception.v}（${tone}），${tension}；主导脑区 ${focus}；不确定度 ${interoception.uncertainty}。`
    + '只影响措辞的松紧与节奏，不得向用户描述这些数值，也不得声称自己有感受。';
}
