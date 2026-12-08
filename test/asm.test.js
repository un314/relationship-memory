import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/core/config.js';
import { updateAsm, topEmotions } from '../src/affect/state.js';

const cfg = loadConfig();
const NOW = new Date('2026-10-01T20:00:00Z');

function vad(v, a, d, confidence = 0.8) {
  return { v, a, d, confidence };
}

test('冷启动使用群体先验，满 8 轮后切换个体基线', () => {
  let state = null;
  let trace = null;
  for (let i = 0; i < 8; i += 1) {
    trace = updateAsm(state, vad(0.2, 0.4, 0.5), NOW, cfg, 'u1');
    state = trace;
  }
  assert.equal(state.n, 8);
  assert.equal(state.baselineMode, 'personal');
  assert.ok(Math.abs(state.baseline.v.mean - 0.2) < 0.001);
});

test('EWMA 平滑而不是直接跳变', () => {
  const first = updateAsm(null, vad(0, 0.3, 0.5), NOW, cfg, 'u2');
  const second = updateAsm(first, vad(1, 0.9, 0.8), NOW, cfg, 'u2');
  assert.ok(Math.abs(second.v - cfg.asm.alpha) < 0.001);
});

test('模糊隶属度输出可解释的主要情绪', () => {
  const state = updateAsm(null, vad(0.9, 0.7, 0.8), NOW, cfg, 'u3');
  const top = topEmotions(state.membership, 2);
  assert.equal(top[0].name, 'joy');
  assert.ok(top[0].mu > 0.5);
});

test('不同用户的基线互不复用', () => {
  const a = updateAsm(null, vad(-0.5, 0.7, 0.3), NOW, cfg, 'a');
  const b = updateAsm(null, vad(0.5, 0.2, 0.8), NOW, cfg, 'b');
  assert.notEqual(a.baseline.v.mean, b.baseline.v.mean);
});
