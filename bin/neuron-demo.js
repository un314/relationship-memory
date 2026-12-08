#!/usr/bin/env node
/**
 * 神经元骨架演示：静息 → 感觉刺激 → 唤醒与压力脉冲。
 * 只打印可观测指标，不涉及语言模型。
 */
import { Brain } from '../src/neuron/index.js';

const brain = new Brain();

function line(char = '─', count = 72) {
  return char.repeat(count);
}

function printSnapshot(snapshot, title) {
  console.log(`\n${line()}\n${title}\n${line()}`);
  console.log(`节拍 ${snapshot.tick} | 生物时间 ${snapshot.timeMs}ms | 神经元 ${snapshot.neurons} | 突触 ${snapshot.synapses} | 本拍脉冲 ${snapshot.lastTickSpikes}`);
  console.log('\n脑区放电率（Hz）：');
  for (const region of snapshot.regions) {
    const bar = '█'.repeat(Math.min(24, Math.round(region.rateHz)));
    console.log(`  ${region.label.padEnd(8, ' ')} ${String(region.rateHz.toFixed(1)).padStart(5)}  ${bar}`);
  }
  const mods = snapshot.modulators
    .map((mod) => `${mod.label} ${mod.value.toFixed(2)}`)
    .join('  ');
  console.log(`\n调质：${mods}`);
  const c = snapshot.criticality;
  console.log(`临界性：σ=${c.sigma}  活跃步=${c.activeSteps}  雪崩=${c.avalanches}  平均规模=${c.meanSize}  最大=${c.maxSize}`);
  const a = snapshot.affective;
  console.log(`读出：效价 ${a.v}  唤醒 ${a.a}  掌控 ${a.d}`);
}

printSnapshot(brain.tick(3), '① 静息基线');

console.log('\n>> 感觉皮层注入 14μA，持续 40ms（相当于「听到一句话」）');
brain.stimulate('sensory', 14, { ms: 40 });
printSnapshot(brain.tick(2), '② 刺激到达');

console.log('\n>> 去甲肾上腺素 +0.40、皮质醇 +0.20（唤醒升高、压力累积）');
brain.pulseModulator('norepinephrine', 0.4);
brain.pulseModulator('cortisol', 0.2);
brain.stimulate('sensory', 18, { ms: 60 });
printSnapshot(brain.tick(3), '③ 唤醒与压力叠加');

console.log('\n>> 撤掉刺激，观察回落');
printSnapshot(brain.tick(6), '④ 回落');
