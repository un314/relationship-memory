import test from 'node:test';
import assert from 'node:assert/strict';

import { Brain, NEURON_TYPES } from '../src/neuron/index.js';

function config(overrides = {}) {
  return {
    seed: 7,
    regions: [
      { name: 'sensory', label: '感觉皮层', size: 120, typeMix: { rs: 0.8, fs: 0.2 } },
      { name: 'amygdala', label: '杏仁核', size: 80, typeMix: { rs: 0.75, fs: 0.25 } },
      { name: 'prefrontal', label: '前额叶', size: 100, typeMix: { rs: 0.8, fs: 0.2 } },
    ],
    wiring: [
      { from: 'sensory', to: 'amygdala', p: 0.02, weight: 4, delay: [1, 2] },
      { from: 'amygdala', to: 'prefrontal', p: 0.02, weight: 3, delay: [1, 2] },
    ],
    ...overrides,
  };
}

test('网络构建：脑区、神经元、突触索引一致', () => {
  const brain = new Brain({ overrides: config() });
  assert.equal(brain.pools.length, 3);
  assert.equal(brain.neuronCount, 300);
  assert.ok(brain.synapseCount > 0, '应当生成突触');

  const net = brain.net;
  assert.equal(net.outStart.length, net.total + 1);
  assert.equal(net.inSyn.length, net.synCount);
  let outTotal = 0;
  for (let i = 0; i < net.total; i += 1) outTotal += net.outStart[i + 1] - net.outStart[i];
  assert.equal(outTotal, net.synCount);
  assert.ok(NEURON_TYPES.rs && NEURON_TYPES.fs);
});

test('静息稳定：不刺激也不会发散或出现 NaN', () => {
  const brain = new Brain({ overrides: config() });
  const snapshot = brain.tick(8);
  for (const region of snapshot.regions) {
    assert.ok(Number.isFinite(region.rateHz));
    assert.ok(region.rateHz >= 0 && region.rateHz < 200, `${region.name} 放电率异常：${region.rateHz}`);
  }
  for (let i = 0; i < brain.net.total; i += 1) {
    assert.ok(Number.isFinite(brain.net.v[i]));
    assert.ok(Number.isFinite(brain.net.u[i]));
  }
});

test('刺激会提高感觉皮层放电率', () => {
  const control = new Brain({ overrides: config() });
  control.tick(4);
  const baseline = control.snapshot().regions.find((r) => r.name === 'sensory').rateHz;

  const stimulated = new Brain({ overrides: config() });
  stimulated.stimulate('sensory', 40, { ms: 80 });
  stimulated.tick(4);
  const driven = stimulated.snapshot().regions.find((r) => r.name === 'sensory').rateHz;

  assert.ok(driven > baseline, `刺激后应更高：基线 ${baseline}，刺激 ${driven}`);
});

test('调质脉冲提高增益并向基线回落', () => {
  const brain = new Brain({ overrides: config() });
  const baseGain = brain.modulators.gains.inputGain;
  brain.pulseModulator('norepinephrine', 0.4);
  assert.ok(brain.modulators.gains.inputGain > baseGain);
  const peak = brain.getModulator('norepinephrine');
  brain.tick(6);
  assert.ok(brain.getModulator('norepinephrine') < peak, '调质应衰减');
  assert.ok(brain.getModulator('norepinephrine') > 0.35, '但不该一步归零');
});

test('STDP 改变权重且不越界', () => {
  const brain = new Brain({
    overrides: config({
      homeostasis: { enabled: false },
      plasticity: { enabled: true, aPlus: 0.02, aMinus: 0.02, wMax: 14, wMin: 0.2, learningRate: 1 },
    }),
  });
  const before = Float32Array.from(brain.net.synWeight);
  brain.stimulate('sensory', 50, { ms: 200 });
  brain.tick(12);

  let changed = 0;
  for (let i = 0; i < brain.net.synCount; i += 1) {
    const weight = brain.net.synWeight[i];
    assert.ok(Number.isFinite(weight));
    assert.ok(weight >= 0.05 && weight <= 14, `权重越界：${weight}`);
    if (Math.abs(weight - before[i]) > 1e-6) changed += 1;
  }
  assert.ok(changed > 0, '应当有权重被改写');
});

test('临界性监测给出有限统计', () => {
  const brain = new Brain({ overrides: config() });
  brain.stimulate('sensory', 30, { ms: 200 });
  const snapshot = brain.tick(10);
  const c = snapshot.criticality;
  assert.ok(Number.isFinite(c.sigma));
  assert.ok(c.sigma >= 0 && c.sigma < 10);
  assert.ok(c.samples > 0);
  assert.ok(c.avalanches >= 0);
});

test('同一 seed 完全可复现，不同 seed 会分岔', () => {
  const run = (seed) => {
    const brain = new Brain({ overrides: config({ seed }) });
    brain.stimulate('sensory', 35, { ms: 120 });
    const snapshot = brain.tick(6);
    return snapshot.regions.map((region) => region.rateHz);
  };

  assert.deepEqual(run(7), run(7), '同 seed 应完全一致');
  assert.notDeepEqual(run(7), run(8), '不同 seed 应产生不同轨迹');
});

test('未知脑区会给出明确报错', () => {
  const brain = new Brain({ overrides: config() });
  assert.throws(() => brain.stimulate('cerebellum', 10), /未知脑区/);
});
