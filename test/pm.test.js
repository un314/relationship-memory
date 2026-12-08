import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/core/config.js';
import {
  assessDimension, decideRewrite, evidenceWeight, nextValue,
} from '../src/identity/self-model.js';
import { DAY_MS } from '../src/core/util.js';

const cfg = loadConfig();
const NOW = new Date('2026-11-01T12:00:00Z');

function event({
  id = 1,
  ts = NOW,
  type = 'casual',
  valence = -0.6,
  arousal = 0,
  salience = 0.9,
  reliability = 1,
} = {}) {
  return { id, ts, type, valence, arousal, salience, reliability, archived: false };
}

function observation(x, opts = {}) {
  return {
    eventId: opts.eventId ?? 1,
    x,
    isCounter: Boolean(opts.isCounter),
    event: event({ id: opts.eventId ?? 1, ...opts.event }),
  };
}

function approx(actual, expected, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} !≈ ${expected}`);
}

test('半衰期 180 天时强度减半', () => {
  const e = event({ ts: new Date(NOW.getTime() - 180 * DAY_MS), salience: 1, reliability: 1 });
  approx(evidenceWeight({ event: e }, NOW, cfg), 0.5);
});

test('单一事件不足以形成人格结论，c 被 c_low 封顶', () => {
  const result = assessDimension({
    dimension: 'emotional_stability',
    observations: [observation(0.2), observation(0.2, { eventId: 2, event: { valence: -0.6 } })],
    now: NOW,
    cfg,
    priorValue: 0.7,
  });
  approx(result.W, 1.8);
  assert.equal(result.belowMinSample, true);
  assert.ok(result.confidence <= cfg.pm.cLow);
});

test('持续一周一致证据：c 达到 active 阈值，并触发 P4 渐变改写', () => {
  const observations = Array.from({ length: 7 }, (_, i) => observation(0.2, {
    eventId: i + 1,
    event: { ts: new Date(NOW.getTime() - (7 - i) * DAY_MS), salience: i === 6 ? 0.2 : 0.9 },
  }));

  const stats = assessDimension({
    dimension: 'emotional_stability',
    observations,
    now: NOW,
    cfg,
    priorValue: 0.7,
  });
  assert.ok(stats.confidence >= cfg.pm.cMin, `c=${stats.confidence}`);
  approx(stats.value, 0.2);

  const impression = {
    value: 0.7,
    confidence: 0.7,
    weight: 0.6,
    lastRewrite: new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
    auditDenied: false,
  };
  const decision = decideRewrite({
    impression,
    newEvents: [observations[6].event],
    now: NOW,
    cfg,
    stats,
  });
  assert.equal(decision.reason, 'P4_gradual');

  const value = nextValue({
    reason: decision.reason,
    priorValue: 0.7,
    observedMean: stats.value,
    alpha: cfg.pm.meanMixAlpha,
  });
  approx(value, cfg.pm.meanMixAlpha * 0.2 + (1 - cfg.pm.meanMixAlpha) * 0.7);
});

test('自相矛盾证据不产生人格结论', () => {
  const observations = Array.from({ length: 7 }, (_, i) => observation(i % 2 === 0 ? 0 : 1, {
    eventId: 100 + i,
    event: { ts: new Date(NOW.getTime() - (7 - i) * DAY_MS) },
  }));
  const result = assessDimension({
    dimension: 'emotional_stability',
    observations,
    now: NOW,
    cfg,
    priorValue: 0.7,
  });
  assert.ok(result.confidence < cfg.pm.cMin);
  assert.ok(result.consistency < 0.05, `consistency=${result.consistency}`);
});

test('P1 阈值为严格大于，恰好 0.35 不触发跳变', () => {
  const impression = {
    value: 0.7,
    confidence: 0.5,
    weight: 0.5,
    lastRewrite: new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
    auditDenied: false,
  };
  const stats = { value: 0.7, rho: 0, W: 1 };
  const exact = decideRewrite({
    impression,
    newEvents: [event({ valence: -1, salience: 0.35 })],
    now: NOW,
    cfg,
    stats,
  });
  assert.notEqual(exact.reason, 'P1_jump');

  const above = decideRewrite({
    impression,
    newEvents: [event({ valence: -0.95, salience: 0.95 })],
    now: NOW,
    cfg,
    stats,
  });
  assert.equal(above.reason, 'P1_jump');
});

test('P0 冲突优先于一切', () => {
  const impression = {
    value: 0.7,
    confidence: 0.5,
    weight: 0.5,
    lastRewrite: NOW.toISOString(),
    auditDenied: false,
  };
  const decision = decideRewrite({
    impression,
    newEvents: [event({ type: 'conflict', valence: -0.2, salience: 0.2 })],
    now: NOW,
    cfg,
    stats: { value: 0.7, rho: 0.9, W: 1 },
  });
  assert.equal(decision.reason, 'P0_forced_conflict');
});

test('冷却期内普通事件被阻断，大事件可突破', () => {
  const impression = {
    value: 0.7,
    confidence: 0.5,
    weight: 0.5,
    lastRewrite: new Date(NOW.getTime() - 3_600_000).toISOString(),
    auditDenied: false,
  };
  const stats = { value: 0.7, rho: 0, W: 1 };

  const blocked = decideRewrite({
    impression,
    newEvents: [event({ valence: -0.9, salience: 0.4 })],
    now: NOW,
    cfg,
    stats,
  });
  assert.equal(blocked.reason, null);
  assert.equal(blocked.blocked, 'cooldown');

  const override = decideRewrite({
    impression,
    newEvents: [event({ valence: -0.95, salience: 0.95 })],
    now: NOW,
    cfg,
    stats,
  });
  assert.equal(override.reason, 'P1_jump');
});

test('用户否认触发 P2 强制重写', () => {
  const impression = {
    value: 0.7,
    confidence: 0.5,
    weight: 0.5,
    lastRewrite: new Date(NOW.getTime() - 3_600_000).toISOString(),
    auditDenied: true,
  };
  const decision = decideRewrite({
    impression,
    newEvents: [event({ valence: -0.1, salience: 0.2 })],
    now: NOW,
    cfg,
    stats: { value: 0.7, rho: 0, W: 1 },
  });
  assert.equal(decision.reason, 'P2_audit_override');
});

test('反例超限转人工核对（P3）', () => {
  const impression = {
    value: 0.7,
    confidence: 0.5,
    weight: 0.5,
    lastRewrite: new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
    auditDenied: false,
  };
  const decision = decideRewrite({
    impression,
    newEvents: [event({ valence: -0.1, salience: 0.2 })],
    now: NOW,
    cfg,
    stats: { value: 0.7, rho: 0.5, W: 2 },
  });
  assert.equal(decision.reason, 'P3_review');
});

test('跳变使用观测值，渐变使用 EWMA', () => {
  approx(nextValue({
    reason: 'P1_jump', priorValue: 0.7, observedMean: 0.2, alpha: 0.35,
  }), 0.2);
  approx(nextValue({
    reason: 'P4_gradual', priorValue: 0.7, observedMean: 0.2, alpha: 0.35,
  }), 0.525);
});
