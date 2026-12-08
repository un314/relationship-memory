import { clamp, round } from '../../core/util.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const TYPE_LABEL = {
  conflict: '冲突',
  repair: '修复',
  promise: '承诺',
  help: '求助/支持',
  disclosure: '自我披露',
  casual: '日常',
};

const TYPE_WEIGHT = {
  conflict: 1.0,
  repair: 0.9,
  promise: 0.8,
  disclosure: 0.7,
  help: 0.6,
  casual: 0.2,
};

export const DEFAULT_CONSOLIDATION = {
  enabled: true,
  debtThreshold: 1.0,
  fullCooldownHours: 6,
  stressCooldownHours: 2,
  maxEventsPerRun: 120,
  maxEpisodesPerRun: 30,
  dedupeSimilarity: 0.8,
  dedupeWindowHours: 24,
  segmentGapHours: 6,
  segmentOverlap: 0.2,
  segmentTurnMinutes: 30,
  maxEventsPerEpisode: 20,
  replayStrengthGain: 0.25,
  decayPerRun: 0.94,
  shyFactor: 0.9,
  minStrength: 0.2,
};

function settings(cfg = {}) {
  return { ...DEFAULT_CONSOLIDATION, ...(cfg.consolidation ?? {}) };
}

function normalizeText(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** 文本 → 二元组集合，用于近似重复与主题重合判断。 */
export function tokenSet(text) {
  const normalized = normalizeText(text);
  if (normalized.length <= 1) return new Set(normalized ? [normalized] : []);
  const grams = new Set();
  for (let i = 0; i < normalized.length - 1; i += 1) grams.add(normalized.slice(i, i + 2));
  return grams;
}

export function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * 巩固债务：事件量、显著性、待核对、未结议题、间隔时间五项合成。
 */
export function consolidationDebt({
  events = [], openAudits = 0, unresolved = 0, now = new Date(), lastRunAt = null,
} = {}) {
  const nowMs = new Date(now).getTime();
  const salienceSum = events.reduce((sum, event) => {
    const ageDays = Math.max(0, (nowMs - new Date(event.ts).getTime()) / DAY_MS);
    return sum + (event.salience ?? 0) * Math.exp(-ageDays / 7);
  }, 0);
  const sinceMs = lastRunAt ? new Date(lastRunAt).getTime() : (events[0] ? new Date(events[0].ts).getTime() : nowMs);
  const hours = Math.max(0, (nowMs - sinceMs) / HOUR_MS);
  const debt = 0.03 * events.length
    + 0.06 * salienceSum
    + 0.10 * openAudits
    + 0.12 * unresolved
    + 0.05 * Math.min(hours / 24, 3);
  return round(debt, 3);
}

export function shouldConsolidate({
  debt, hoursSince, pendingCount, openAudits = 0, unresolved = 0, cfg = {},
}) {
  const c = settings(cfg);
  const stress = unresolved >= 3 || openAudits >= 2;
  const cooldown = stress ? c.stressCooldownHours : c.fullCooldownHours;
  if (pendingCount < 5 && debt < c.debtThreshold) {
    return { run: false, mode: null, reason: '事件太少，先攒着' };
  }
  if (hoursSince < cooldown) {
    return { run: false, mode: null, reason: `冷却中，还差 ${round(cooldown - hoursSince, 1)} 小时` };
  }
  if (debt >= c.debtThreshold) {
    return { run: true, mode: stress ? 'partial' : 'full', reason: '债务达到阈值' };
  }
  if (hoursSince >= 12 && pendingCount >= 5) {
    return { run: true, mode: 'partial', reason: '会话启动增量' };
  }
  return { run: false, mode: null, reason: '债务未达阈值' };
}

/** 近似重复合并：相邻、时间窗内、包含系数高。原文保留，只合并为一条代表。 */
export function dedupeEvents(events, { similarity = 0.8, windowHours = 24 } = {}) {
  const groups = [];
  for (const event of events) {
    const previous = groups[groups.length - 1];
    if (previous) {
      const gap = Math.abs(new Date(event.ts).getTime() - new Date(previous.ts).getTime());
      const left = tokenSet(event.summary);
      const right = tokenSet(previous.summary);
      const containment = left.size && right.size
        ? [...left].filter((token) => right.has(token)).length / Math.min(left.size, right.size)
        : 0;
      if (gap <= windowHours * HOUR_MS && containment >= similarity) {
        previous.mergedIds.push(event.id);
        previous.mergedCount += 1;
        continue;
      }
    }
    groups.push({ ...event, mergedIds: [event.id], mergedCount: 1 });
  }
  return groups;
}

function unionTokens(sets) {
  const union = new Set();
  for (const set of sets) for (const token of set) union.add(token);
  return union;
}

/** 按时间间隔与主题重合切分 episode。 */
export function segmentEpisodes(groups, {
  gapHours = 6, minOverlap = 0.2, maxEvents = 20, turnMinutes = 30,
} = {}) {
  const episodes = [];
  let current = null;
  let endMs = 0;
  let recent = [];

  const ordered = [...groups].sort(
    (left, right) => new Date(left.ts).getTime() - new Date(right.ts).getTime(),
  );

  for (const group of ordered) {
    const startMs = new Date(group.ts).getTime();
    const tokens = tokenSet(group.summary);
    const overlap = recent.length ? jaccard(tokens, unionTokens(recent)) : 1;
    const gap = current ? (startMs - endMs) / HOUR_MS : 0;
    const split = !current
      || gap > gapHours
      || current.groups.length >= maxEvents
      || (gap > turnMinutes / 60 && overlap < minOverlap);

    if (split) {
      current = { groups: [] };
      episodes.push(current);
      recent = [];
    }
    current.groups.push(group);
    endMs = startMs;
    recent = [...recent, tokens].slice(-3);
  }

  return episodes.map(buildEpisode);
}

function buildEpisode(episode) {
  const groups = episode.groups;
  const eventIds = groups.flatMap((group) => group.mergedIds);
  const counts = new Map();
  for (const group of groups) counts.set(group.type, (counts.get(group.type) ?? 0) + 1);
  const dominantType = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || TYPE_WEIGHT[right[0]] - TYPE_WEIGHT[left[0]])[0][0];
  const meanV = groups.reduce((sum, group) => sum + group.valence, 0) / groups.length;
  const meanA = groups.reduce((sum, group) => sum + group.arousal, 0) / groups.length;
  const peakSalience = Math.max(...groups.map((group) => group.salience));
  const openConflicts = groups.filter((group) => group.type === 'conflict' && !group.repaired).length;
  const importance = clamp(
    0.30 * Math.abs(meanV)
    + 0.20 * meanA
    + 0.20 * peakSalience
    + 0.15 * (TYPE_WEIGHT[dominantType] ?? 0.2)
    + 0.10 * (openConflicts > 0 ? 1 : 0)
    + 0.05 * (groups.length > 1 ? 1 : 0),
    0,
    1,
  );

  return {
    t0: groups[0].ts,
    t1: groups[groups.length - 1].ts,
    groups,
    eventIds,
    dominantType,
    meanV: round(meanV, 3),
    meanA: round(meanA, 3),
    peakSalience: round(peakSalience, 3),
    importance: round(importance, 3),
    openConflicts,
  };
}

export function summarizeEpisode(episode) {
  const label = TYPE_LABEL[episode.dominantType] ?? episode.dominantType;
  const groups = episode.groups;
  const clip = (text, length = 26) => (text.length > length ? `${text.slice(0, length)}…` : text);
  const first = clip(groups[0].summary);
  const last = clip(groups[groups.length - 1].summary);
  const changed = episode.openConflicts > 0
    ? `留下 ${episode.openConflicts} 处待修复的冲突`
    : (episode.meanV > 0.15 ? '正向互动累积' : '日常互动为主');
  return [
    `发生：${label} ×${groups.length}（${first}${groups.length > 1 ? ` → ${last}` : ''}）`,
    `为什么重要：峰值显著度 ${episode.peakSalience}，平均效价 ${episode.meanV}`,
    `改变了什么：${changed}`,
    `还欠什么：${episode.openConflicts > 0 ? '需要归因或修复' : '无'}`,
  ].join('\n');
}

export function selectReplayEvents(events, { limit = 120, now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();
  const scored = events.map((event) => {
    const ageDays = Math.max(0, (nowMs - new Date(event.ts).getTime()) / DAY_MS);
    const priority = 0.35 * Math.abs(event.valence)
      + 0.25 * event.arousal
      + 0.20 * event.salience
      + 0.15 * (TYPE_WEIGHT[event.type] ?? 0.2)
      + 0.05 * Math.exp(-ageDays / 30);
    return { event, priority: round(priority, 4) };
  });
  scored.sort((left, right) => right.priority - left.priority || left.event.id - right.event.id);
  return scored.slice(0, limit);
}

/**
 * 重放—巩固：分段 → 打分 → 摘要 → 落库 → 改写 engram 强度。
 * 原文一条不删；当前只改写记忆强度与生成 episode，不改画像与关系。
 */
export function runConsolidation({
  store, userId, cfg, now = new Date(), force = false, trigger = 'manual', onReplay = null,
}) {
  const c = settings(cfg);
  store.ensureUser(userId);
  const relation = store.getRelation(userId) ?? { unresolved: [] };
  const allEvents = store.listEvents(userId, { limit: 5000, includeArchived: true });
  const runs = store.listConsolidationRuns(userId, { limit: 1 });
  const lastRunAt = runs[0]?.ran_at ?? null;

  const pending = lastRunAt
    ? allEvents.filter((event) => new Date(event.ts) > new Date(lastRunAt))
    : allEvents;
  const openAudits = store.listAudits(userId, { onlyOpen: true }).length;
  const unresolved = (relation.unresolved ?? []).length;
  const hoursSince = lastRunAt
    ? (new Date(now).getTime() - new Date(lastRunAt).getTime()) / HOUR_MS
    : 72;
  const debt = consolidationDebt({
    events: pending, openAudits, unresolved, now, lastRunAt,
  });
  const decision = shouldConsolidate({
    debt, hoursSince, pendingCount: pending.length, openAudits, unresolved, cfg,
  });

  if (!force && !decision.run) {
    return {
      skipped: true,
      reason: decision.reason,
      debt,
      hoursSince: round(hoursSince, 1),
      pending: pending.length,
    };
  }
  if (!pending.length) {
    return { skipped: true, reason: '没有新事件', debt, hoursSince: round(hoursSince, 1) };
  }

  const batch = pending
    .slice(-c.maxEventsPerRun * 2)
    .sort((left, right) => new Date(left.ts).getTime() - new Date(right.ts).getTime());
  const deduped = dedupeEvents(batch, {
    similarity: c.dedupeSimilarity,
    windowHours: c.dedupeWindowHours,
  });
  const episodes = segmentEpisodes(deduped, {
    gapHours: c.segmentGapHours,
    minOverlap: c.segmentOverlap,
    maxEvents: c.maxEventsPerEpisode,
    turnMinutes: c.segmentTurnMinutes,
  })
    .map((episode) => ({
      ...episode,
      summary: summarizeEpisode(episode),
      userId,
      createdAt: now,
    }))
    .sort((left, right) => right.importance - left.importance)
    .slice(0, c.maxEpisodesPerRun);

  const replay = selectReplayEvents(batch, { limit: c.maxEventsPerRun, now });
  const replaySet = new Set(replay.map((item) => item.event.id));
  for (const item of replay) {
    if (onReplay) onReplay(item.event, item.priority);
  }

  const current = new Map(store.getEngramStrengths(userId).map((row) => [row.eventId, row.strength]));
  const shyFactor = clamp(c.shyFactor ?? 0.9, 0.5, 1);
  const isShyExempt = (event) => (
    event.type === 'disclosure'
    || (event.salience ?? 0) >= 0.7
    || (event.type === 'conflict' && !event.repaired)
  );
  const strengthUpdates = [];
  for (const event of batch) {
    const before = current.get(event.id) ?? 1;
    const exempt = isShyExempt(event);
    const isRoutineLowSalience = !exempt && event.type === 'casual' && (event.salience ?? 0) < 0.45;
    let after;
    let replayed = replaySet.has(event.id);
    let shyDownscaled = false;

    if (replayed && !isRoutineLowSalience) {
      // 重要/非日常琐事被重放：强化记忆痕迹
      after = Math.min(2, before + c.replayStrengthGain);
    } else if (isRoutineLowSalience) {
      // 睡眠期 SHY 突触稳态下调：轻度压低低显著度日常噪音，防止长期过拟合
      after = Math.max(c.minStrength, before * shyFactor);
      replayed = false;
      shyDownscaled = true;
    } else if (exempt) {
      // 严格豁免：自我披露、高显著度（>=0.7）、未结冲突绝不被睡眠下调
      after = before;
    } else {
      after = Math.max(c.minStrength, before * c.decayPerRun);
    }

    store.saveEngramStrength(userId, event.id, round(after, 4), replayed ? now : null);
    strengthUpdates.push({
      eventId: event.id,
      before: round(before, 3),
      after: round(after, 3),
      replayed,
      exempt,
      shyDownscaled,
    });
  }

  const runId = store.saveConsolidationRun({
    userId,
    ranAt: now,
    trigger,
    debt,
    eventsIn: batch.length,
    episodesOut: episodes.length,
    replayed: replay.length,
    report: {
      mode: decision.mode ?? 'manual',
      deduped: deduped.length,
      unresolved,
      openAudits,
    },
  });
  for (const episode of episodes) store.saveEpisode({ ...episode, runId });

  return {
    skipped: false,
    runId,
    trigger,
    mode: decision.mode ?? 'manual',
    debt,
    hoursSince: round(hoursSince, 1),
    eventsIn: batch.length,
    deduped: deduped.length,
    episodes: episodes.map((episode) => ({
      t0: episode.t0,
      t1: episode.t1,
      eventCount: episode.eventIds.length,
      dominantType: episode.dominantType,
      importance: episode.importance,
      summary: episode.summary,
    })),
    replayed: replay.length,
    strengthGained: strengthUpdates.filter((item) => item.replayed).length,
    strengthDecayed: strengthUpdates.filter((item) => !item.replayed).length,
    strengthUpdates,
  };
}
