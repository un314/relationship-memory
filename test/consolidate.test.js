import test from 'node:test';
import assert from 'node:assert/strict';

import {
  consolidationDebt, dedupeEvents, segmentEpisodes, shouldConsolidate, summarizeEpisode, runConsolidation,
} from '../src/memory/consolidate/run.js';
import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';

const DAY = 86_400_000;
const now = new Date('2026-10-30T12:00:00.000Z');

function seed(store, userId, items) {
  for (const item of items) {
    store.addEvent({
      userId,
      ts: new Date(now.getTime() - (item.days ?? 0) * DAY - (item.hours ?? 0) * 3_600_000),
      type: item.type ?? 'casual',
      summary: item.summary,
      valence: item.v ?? 0,
      arousal: item.a ?? 0.4,
      dominance: 0.5,
      salience: item.salience ?? 0.5,
      reliability: 1,
      repaired: item.type === 'repair',
      wasNegative: (item.v ?? 0) < 0,
    });
  }
}

test('去重：近似重复合并，代表保留最早一条', () => {
  const groups = dedupeEvents([
    { id: 1, ts: now, summary: '你加班到很晚，被同事抢功，很憋屈', type: 'conflict' },
    { id: 2, ts: new Date(now.getTime() + 3_600_000), summary: '你加班到很晚，被同事抢功，很憋屈啊', type: 'conflict' },
    { id: 3, ts: new Date(now.getTime() + 7 * DAY), summary: '周末你去爬山', type: 'disclosure' },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].mergedIds, [1, 2]);
});

test('分段：时间间隔超过阈值就切新 episode', () => {
  const groups = dedupeEvents([
    { id: 1, ts: now, summary: '被同事抢功，很憋屈', type: 'conflict', valence: -0.8, arousal: 0.8, salience: 0.9 },
    { id: 2, ts: new Date(now.getTime() - 3 * DAY), summary: '周末去爬山，很放松', type: 'disclosure', valence: 0.7, arousal: 0.4, salience: 0.5 },
  ], { similarity: 0.9 });
  const episodes = segmentEpisodes(groups, { gapHours: 6 });
  assert.equal(episodes.length, 2);
});

test('分段：同一时段内的连续对话合并，即便用词不同', () => {
  const groups = dedupeEvents([
    { id: 1, ts: now, summary: '被同事抢功，很憋屈', type: 'conflict', valence: -0.8, arousal: 0.8, salience: 0.9 },
    { id: 2, ts: new Date(now.getTime() + 10 * 60_000), summary: '他把锅甩给我，我更气了', type: 'conflict', valence: -0.7, arousal: 0.8, salience: 0.85 },
  ], { similarity: 0.99 });
  const episodes = segmentEpisodes(groups, { gapHours: 6, turnMinutes: 30 });
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].eventIds.length, 2);
});

test('债务：五项合成且随事件量上升', () => {
  const events = Array.from({ length: 10 }, () => ({ ts: now, salience: 0.9 }));
  const low = consolidationDebt({ events: [], openAudits: 0, unresolved: 0, now, lastRunAt: now });
  const high = consolidationDebt({ events, openAudits: 2, unresolved: 3, now, lastRunAt: new Date(now.getTime() - 24 * 3_600_000) });
  assert.ok(high > low);
  assert.ok(high > 1);
});

test('触发：冷却期内不跑，压力状态用短冷却', () => {
  const cfg = { consolidation: { fullCooldownHours: 6, stressCooldownHours: 2 } };
  const cooling = shouldConsolidate({ debt: 1.2, hoursSince: 3, pendingCount: 20, unresolved: 0, cfg });
  const stressed = shouldConsolidate({ debt: 1.2, hoursSince: 3, pendingCount: 20, unresolved: 3, cfg });
  assert.equal(cooling.run, false);
  assert.equal(stressed.run, true);
  assert.equal(stressed.mode, 'partial');
});

test('巩固：生成 episode、改写强度、原文一条不删', () => {
  const store = new Store(':memory:');
  const userId = 'consolidate';
  const cfg = loadConfig({ neuron: { enabled: false }, consolidation: { maxEventsPerRun: 2 } });
  seed(store, userId, [
    { days: 6, type: 'conflict', v: -0.8, a: 0.8, salience: 0.9, summary: '你加班到很晚，被同事抢功，很憋屈' },
    { days: 6, hours: 1, type: 'conflict', v: -0.75, a: 0.8, salience: 0.9, summary: '你加班到很晚，被同事抢功，特别憋屈' },
    { days: 4, type: 'disclosure', v: 0.2, salience: 0.6, summary: '第一次见面，你说你怕吵' },
    { days: 2, type: 'disclosure', v: -0.4, salience: 0.8, summary: '你提到你养过一只叫小满的猫' },
    { days: 1, type: 'casual', v: -0.2, salience: 0.3, summary: '今天有点累' },
  ]);
  const beforeCount = store.listEvents(userId).length;

  const report = runConsolidation({ store, userId, cfg, now, force: true, trigger: 'test' });
  assert.equal(report.skipped, false);
  assert.ok(report.episodes.length >= 2);
  assert.equal(store.listEvents(userId).length, beforeCount);
  assert.equal(store.listEpisodes(userId).length, report.episodes.length);

  const gained = report.strengthUpdates.filter((item) => item.after > item.before);
  const decayed = report.strengthUpdates.filter((item) => item.after < item.before);
  assert.ok(gained.length > 0);
  assert.ok(decayed.length > 0);
  assert.ok(report.episodes.every((episode) => episode.summary.includes('发生：')));
});

test('巩固：没有新事件时跳过，冷却期内不重复跑', () => {
  const store = new Store(':memory:');
  const userId = 'quiet';
  const cfg = loadConfig({ neuron: { enabled: false } });
  seed(store, userId, [
    { days: 3, summary: '今天有点累' },
    { days: 2, summary: '周末去爬山' },
  ]);

  const first = runConsolidation({ store, userId, cfg, now, force: true, trigger: 'test' });
  assert.equal(first.skipped, false);
  const second = runConsolidation({
    store, userId, cfg, now: new Date(now.getTime() + 3_600_000), force: false,
  });
  assert.equal(second.skipped, true);
});

test('巩固接入引擎：被重放的记忆评分抬升', () => {
  const store = new Store(':memory:');
  const cfg = loadConfig({ neuron: { enabled: false } });
  const engine = new Engine({ store, cfg, userId: 'engine-consolidate' });
  seed(store, 'engine-consolidate', [
    { days: 6, type: 'conflict', v: -0.8, a: 0.8, salience: 0.9, summary: '你加班到很晚，被同事抢功，很憋屈' },
    { days: 3, type: 'casual', v: 0.1, salience: 0.3, summary: '今天有点累' },
    { days: 2, type: 'disclosure', v: 0.7, salience: 0.6, summary: '周末你去爬山，很放松' },
  ]);

  const before = engine.recall('抢功', { limit: 1 }).top;
  const report = engine.consolidate({ force: true, trigger: 'test', now });
  const after = engine.recall('抢功', { limit: 1 }).top;

  assert.equal(report.skipped, false);
  assert.ok(after.score > before.score);
});

test('摘要：四段结构稳定可复现', () => {
  const groups = dedupeEvents([
    { id: 1, ts: now, summary: '被同事抢功，很憋屈', type: 'conflict', valence: -0.8, arousal: 0.8, salience: 0.9, repaired: false },
  ]);
  const [episode] = segmentEpisodes(groups);
  const summary = summarizeEpisode(episode);
  assert.match(summary, /发生：/);
  assert.match(summary, /为什么重要：/);
  assert.match(summary, /改变了什么：/);
  assert.match(summary, /还欠什么：/);
  assert.equal(summary, summarizeEpisode(episode));
});
