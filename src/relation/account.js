import { clamp, daysBetween, round } from '../core/util.js';

/**
 * 关系存量只随事件更新、不随时间衰减；趋势做均值回归，避免把短暂高热期当常态。
 * - 非对称损失厌恶：负面人际冲击权重高于同等正向互动
 * - 目标感知：对着任务/Bug 或第三方吐槽不扣减 AI 关系存量
 * - 预测误差 + 稳定信任底仓：意外正向强化趋势，持续稳定善意始终保留正向底仓，永不被预测误差清零
 * - 重复违约恢复减速但不死锁：恢复系数下限 0.25
 */
export function applyRelationEvent(rel, event, now, cfg, options = {}) {
  const dt = Math.max(0, daysBetween(rel.updatedAt, now));
  const trendAfterReversion = rel.trend * Math.exp(-dt / cfg.rm.trendReversionDays);
  const rawImpact = event.valence * event.salience;

  const target = event.cues?.target ?? 'general';
  const isExternalVenting = event.valence < 0
    && event.type !== 'conflict'
    && (target === 'task' || target === 'third_party');

  const negMultiplier = cfg.rm?.negativeMultiplier ?? 1.6;
  const breachCount = Math.max(0, Number(options.breachCount ?? rel.breachCount ?? 0));
  const recoveryFactor = breachCount >= 2
    ? Math.max(0.25, 1 - 0.2 * (breachCount - 1))
    : 1;

  // 轻微期望值来自当前趋势；计算单轮预测误差（RPE）
  const expectedValence = clamp(trendAfterReversion, -0.6, 0.6);
  const rpe = event.valence - expectedValence;

  let stockDelta = 0;
  let trendDelta = 0;

  if (isExternalVenting) {
    // 吐槽 Bug/任务或第三方：保留用户情绪记录，但不扣减对 AI 的关系存量
    stockDelta = 0;
    trendDelta = 0;
  } else if (rawImpact < 0) {
    const weightedImpact = rawImpact * negMultiplier;
    stockDelta = cfg.rm.stockGain * weightedImpact;
    trendDelta = cfg.rm.trendGain * weightedImpact * (1 + 0.25 * Math.max(0, -rpe));
  } else if (event.valence > 0.15 && event.type !== 'conflict') {
    // 持续正向善意：始终保留正向稳定信任底仓（不被预测误差惩罚到 0）
    const steadyFloor = Math.max(0.015, cfg.rm.stockGain * rawImpact);
    const rpeBonus = rpe > 0 ? 0.008 * Math.min(1, rpe) * event.salience : 0;
    stockDelta = (steadyFloor + rpeBonus) * recoveryFactor;
    trendDelta = cfg.rm.trendGain * rawImpact * (1 + 0.3 * Math.max(0, rpe)) * recoveryFactor;
  } else {
    stockDelta = cfg.rm.stockGain * rawImpact * (rawImpact > 0 ? recoveryFactor : 1);
    trendDelta = cfg.rm.trendGain * rawImpact;
  }

  const stock = clamp(rel.stock + stockDelta, 0, 1);
  const trend = clamp(trendAfterReversion + trendDelta, -1, 1);

  const unresolved = [...rel.unresolved];
  if (event.type === 'conflict' && !event.repaired) {
    if (!unresolved.some((item) => item.eventId === event.id)) {
      unresolved.push({
        eventId: event.id,
        ts: event.ts,
        summary: event.summary,
      });
    }
  }

  const repaired = event.type === 'repair' || event.repaired
    ? { ts: event.ts, summary: event.summary, eventId: event.id }
    : rel.lastRepair;

  return {
    ...rel,
    stock: round(stock),
    trend: round(trend),
    unresolved,
    lastRepair: repaired,
    breachCount,
    updatedAt: now,
  };
}

export function resolveUnresolved(rel, eventIds) {
  const set = new Set(eventIds);
  return {
    ...rel,
    unresolved: rel.unresolved.filter((item) => !set.has(item.eventId)),
  };
}

export function relationSummary(rel) {
  if (!rel) return '（尚无关系状态）';
  const trendSign = rel.trend >= 0 ? '+' : '';
  const unresolved = rel.unresolved.length
    ? `未结议题 ${rel.unresolved.length} 件`
    : '无未结议题';
  const typeText = rel.declaredType === '未定义'
    ? '未声明（默认）'
    : `${rel.declaredType}（用户声明）`;
  return `关系类型=${typeText}；存量=${rel.stock.toFixed(2)}；趋势=${trendSign}${rel.trend.toFixed(2)}；${unresolved}`;
}
