import test from 'node:test';
import assert from 'node:assert/strict';

import { Brain } from '../src/neuron/index.js';
import { applyEventToBrain } from '../src/neuron/bridge.js';
import { readInteroception } from '../src/neuron/readout.js';
import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';

const SMALL_BRAIN = {
  seed: 3,
  regions: [
    { name: 'sensory', label: '感觉皮层', size: 40, typeMix: { rs: 0.8, fs: 0.2 } },
    { name: 'amygdala', label: '杏仁核', size: 30, typeMix: { rs: 0.8, fs: 0.2 } },
    { name: 'prefrontal', label: '前额叶', size: 30, typeMix: { rs: 0.8, fs: 0.2 } },
    { name: 'acc', label: '前扣带', size: 20, typeMix: { rs: 0.8, fs: 0.2 } },
    { name: 'striatum', label: '纹状体', size: 20, typeMix: { rs: 0.8, fs: 0.2 } },
  ],
  wiring: [],
};

test('桥接层：冲突事件提高唤醒与压力，并推进节拍', () => {
  const brain = new Brain({ overrides: SMALL_BRAIN });
  const beforeNe = brain.getModulator('norepinephrine');
  const beforeCortisol = brain.getModulator('cortisol');

  const effect = applyEventToBrain(brain, { type: 'conflict', valence: -0.8, arousal: 0.9 });

  assert.ok(effect.intensity > 0.5);
  assert.equal(effect.label, '冲突');
  assert.ok(brain.getModulator('norepinephrine') > beforeNe);
  assert.ok(brain.getModulator('cortisol') > beforeCortisol);
  assert.equal(brain.snapshot().tick, 3);
});

test('桥接层：修复事件抬升催产素、压低皮质醇', () => {
  const brain = new Brain({ overrides: SMALL_BRAIN });
  const beforeOxytocin = brain.getModulator('oxytocin');
  const beforeCortisol = brain.getModulator('cortisol');

  applyEventToBrain(brain, { type: 'repair', valence: 0.6, arousal: 0.3 });

  assert.ok(brain.getModulator('oxytocin') > beforeOxytocin);
  assert.ok(brain.getModulator('cortisol') < beforeCortisol);
});

test('读出层：情感量有界、返回主导脑区与不确定度', () => {
  const brain = new Brain({ overrides: SMALL_BRAIN });
  brain.tick(2);
  const interoception = readInteroception(brain);

  assert.ok(interoception.v >= -1 && interoception.v <= 1);
  assert.ok(interoception.a >= 0 && interoception.a <= 1);
  assert.ok(interoception.d >= 0 && interoception.d <= 1);
  assert.ok(interoception.uncertainty >= 0 && interoception.uncertainty <= 1);
  assert.equal(interoception.activeRegions.length, 3);
  assert.ok(Number.isFinite(interoception.sigma));
});

test('闭环：同一句话在不同体内历史下给出不同内部偏置', () => {
  const cfg = loadConfig({ neuron: { enabled: true, seed: 7 } });
  const calm = new Engine({ store: new Store(':memory:'), cfg, userId: 'calm' });
  const tense = new Engine({ store: new Store(':memory:'), cfg, userId: 'tense' });

  calm.turn('今天天气不错，出去走了走');
  const calmTrace = calm.turn('行吧，随你');

  tense.turn('你每次都这样，烦死');
  const tenseTrace = tense.turn('行吧，随你');

  const lineOf = (trace) => trace.injection.text
    .split('\n')
    .find((line) => line.startsWith('【内部偏置】'));

  assert.ok(lineOf(calmTrace), '注入卡应包含内部偏置');
  assert.ok(lineOf(tenseTrace), '注入卡应包含内部偏置');
  assert.notEqual(lineOf(calmTrace), lineOf(tenseTrace), '不同体内历史应产生不同偏置');
  assert.ok(
    tenseTrace.neuron.interoception.modulators.cortisol
      > calmTrace.neuron.interoception.modulators.cortisol,
    '冲突历史应留下更高皮质醇',
  );
  assert.ok(tenseTrace.neuron.interoception.a >= calmTrace.neuron.interoception.a);
});

test('闭环：关掉神经元层时不构建网络，注入卡退回纯四模型', () => {
  const cfg = loadConfig({ neuron: { enabled: false } });
  const engine = new Engine({ store: new Store(':memory:'), cfg, userId: 'off' });
  const trace = engine.turn('今天有点累');

  assert.equal(trace.neuron, null);
  assert.equal(engine.brain, null);
  assert.doesNotMatch(trace.injection.text, /【内部偏置】/);
});

test('闭环：单轮事件写入后快照可读，且调质来源可追', () => {
  const cfg = loadConfig({ neuron: { enabled: true, seed: 11 } });
  const engine = new Engine({ store: new Store(':memory:'), cfg, userId: 'trace' });
  const trace = engine.turn('你每次都这样，烦死');

  assert.ok(trace.neuron);
  assert.equal(trace.neuron.effect.type, 'conflict');
  assert.ok(trace.neuron.effect.pulses.some((pulse) => pulse.name === 'norepinephrine'));
  assert.ok(trace.neuron.neurons > 0);
  assert.ok(trace.neuron.synapses > 0);

  const status = engine.status();
  assert.ok(status.neuron.interoception);
  assert.ok(status.injection.text.includes('【内部偏置】'));
});
