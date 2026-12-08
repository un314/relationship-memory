import fs from 'node:fs';
import path from 'node:path';
import { daysBetween, round } from '../../core/util.js';

export function effectiveHalfLife(event, cfg) {
  return cfg.tma.halfLifeDays * (1 + cfg.tma.arousalGainK * event.arousal);
}

/**
 * 事件强度 I(t) = exp(-λ_eff * t)，λ_eff = ln2 / t½_eff。
 * 高唤醒事件的 t½ 更长，因此衰减更慢。
 */
export function decayFactor(event, now, cfg) {
  const age = Math.max(0, daysBetween(event.ts, now));
  const tHalf = effectiveHalfLife(event, cfg);
  return Math.pow(0.5, age / tHalf);
}

export function intensity(event, now, cfg) {
  return round(Math.max(0, event.salience ?? 0) * decayFactor(event, now, cfg), 4);
}

export function tierOf(event, now, cfg) {
  const age = Math.max(0, daysBetween(event.ts, now));
  if (age <= cfg.tma.hotDays) return 'L0_hot';
  if (age <= cfg.tma.archiveThresholdDays) return 'L1_warm';
  return 'L2_cold';
}

export function tierCounts(events, now, cfg) {
  const counts = { L0_hot: 0, L1_warm: 0, L2_cold: 0 };
  for (const event of events) counts[tierOf(event, now, cfg)] += 1;
  return counts;
}

function monthKey(ts) {
  return new Date(ts).toISOString().slice(0, 7);
}

function halfKey(ts) {
  const d = new Date(ts);
  const half = d.getUTCMonth() < 6 ? 'H1' : 'H2';
  return `${d.getUTCFullYear()}-${half}`;
}

function fmtEvent(event) {
  const ts = new Date(event.ts).toISOString().slice(0, 16).replace('T', ' ');
  return `- \`${ts}\` **${event.type}**（salience ${event.salience.toFixed(2)}, v=${event.valence.toFixed(2)}, a=${event.arousal.toFixed(2)}）：${event.summary}`;
}

function aggregate(events) {
  const conflicts = events.filter((e) => e.type === 'conflict');
  const repaired = conflicts.filter((e) => e.repaired);
  return {
    count: events.length,
    conflicts: conflicts.length,
    repaired: repaired.length,
    avgValence: events.length
      ? round(events.reduce((s, e) => s + e.valence, 0) / events.length, 3)
      : 0,
    avgArousal: events.length
      ? round(events.reduce((s, e) => s + e.arousal, 0) / events.length, 3)
      : 0,
  };
}

function writeMonthFile({ dir, month, events, now, userId }) {
  const agg = aggregate(events);
  const lines = [
    `# ${month} 月摘要（${userId}）`,
    '',
    `> 自动生成于 ${new Date(now).toISOString()}，原文仍保留在数据库中，可回溯。`,
    '',
    `- 事件数：${agg.count}`,
    `- 冲突：${agg.conflicts}（已修复 ${agg.repaired}）`,
    `- 平均效价：${agg.avgValence}`,
    `- 平均唤醒：${agg.avgArousal}`,
    '',
    '## 显著事件',
    ...events
      .slice()
      .sort((a, b) => b.salience - a.salience)
      .slice(0, 8)
      .map(fmtEvent),
    '',
  ];
  const filePath = path.join(dir, `${month}.md`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  return { filePath, agg };
}

function writeHalfFile({ dir, half, months, now, userId }) {
  const all = Object.values(months).flat();
  const agg = aggregate(all);
  const lines = [
    `# ${half} 半年档（${userId}）`,
    '',
    `> 自动生成于 ${new Date(now).toISOString()}。半年档是整合压缩，不是删除。`,
    '',
    `- 事件数：${agg.count}`,
    `- 冲突：${agg.conflicts}（已修复 ${agg.repaired}）`,
    `- 平均效价：${agg.avgValence}`,
    '',
    '## 覆盖月份',
    ...Object.entries(months).map(([month, events]) => {
      const m = aggregate(events);
      return `- ${month}：${m.count} 条，冲突 ${m.conflicts}，平均效价 ${m.avgValence}`;
    }),
    '',
  ];
  const filePath = path.join(dir, `half-${half}.md`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  return filePath;
}

/**
 * 归档 = 整合压缩，不是删除。原文保留，包含月摘要与半年档。
 * 只有超过 archiveThresholdDays 的事件才标记 archived。
 */
export function archiveMemory(store, userId, cfg, now, archiveDir) {
  const events = store.listEvents(userId);
  const groups = new Map();
  for (const event of events) {
    const key = monthKey(event.ts);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }

  const files = [];
  const archivedIds = [];
  const coldByHalf = new Map();

  for (const [month, monthEvents] of groups) {
    const oldest = monthEvents.reduce(
      (min, e) => (daysBetween(e.ts, now) > daysBetween(min.ts, now) ? e : min),
      monthEvents[0],
    );
    const age = daysBetween(oldest.ts, now);
    if (age <= cfg.tma.hotDays) continue;

    const [year, mm] = month.split('-');
    const half = Number(mm) <= 6 ? 'H1' : 'H2';
    const dir = path.join(archiveDir, year, half);
    const { filePath, agg } = writeMonthFile({ dir, month, events: monthEvents, now, userId });
    files.push(filePath);

    const cold = monthEvents.filter((e) => daysBetween(e.ts, now) > cfg.tma.archiveThresholdDays);
    for (const event of cold) archivedIds.push(event.id);

    if (cold.length) {
      const key = halfKey(cold[0].ts);
      if (!coldByHalf.has(key)) coldByHalf.set(key, {});
      coldByHalf.get(key)[month] = cold;
    }

    void agg;
  }

  for (const [half, months] of coldByHalf) {
    const [year, h] = half.split('-');
    const dir = path.join(archiveDir, year, h);
    const filePath = writeHalfFile({ dir, half, months, now, userId });
    files.push(filePath);
  }

  if (archivedIds.length) store.markArchived(archivedIds);

  return {
    files,
    months: groups.size,
    archivedEvents: archivedIds.length,
    keptOriginals: true,
  };
}
