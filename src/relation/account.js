import { clamp, daysBetween, round } from '../core/util.js';

/**
 * 关系存量只随事件更新、不随时间衰减；趋势做均值回归，避免把短暂高热期当常态。
 */
export function applyRelationEvent(rel, event, now, cfg) {
  const dt = Math.max(0, daysBetween(rel.updatedAt, now));
  const trendAfterReversion = rel.trend * Math.exp(-dt / cfg.rm.trendReversionDays);
  const impact = event.valence * event.salience;

  const stock = clamp(rel.stock + cfg.rm.stockGain * impact, 0, 1);
  const trend = clamp(trendAfterReversion + cfg.rm.trendGain * impact, -1, 1);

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
