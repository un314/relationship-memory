import { clamp, round } from '../core/util.js';

/**
 * 桥接层：把「发生了什么」翻译成神经元的输入。
 * 只做映射，不做语义判断——事件类型仍由感知层给出。
 * 这一层必须保持可读、可审计：任何映射都能在表里找到出处。
 */
export const EVENT_EFFECTS = {
  conflict: {
    label: '冲突',
    pulses: { norepinephrine: 0.35, cortisol: 0.25, dopamine: -0.08, serotonin: -0.05 },
    stimuli: [['sensory', 18, 60], ['amygdala', 14, 80]],
  },
  repair: {
    label: '修复',
    pulses: { oxytocin: 0.3, serotonin: 0.15, cortisol: -0.18, norepinephrine: -0.12 },
    stimuli: [['prefrontal', 16, 60], ['acc', 12, 60]],
  },
  promise: {
    label: '承诺',
    pulses: { oxytocin: 0.12, serotonin: 0.08 },
    stimuli: [['prefrontal', 10, 50], ['striatum', 8, 50]],
  },
  help: {
    label: '求助',
    pulses: { oxytocin: 0.1, acetylcholine: 0.1 },
    stimuli: [['prefrontal', 10, 50], ['insula', 8, 50]],
  },
  disclosure: {
    label: '自我披露',
    pulses: { oxytocin: 0.15, acetylcholine: 0.12, norepinephrine: 0.05 },
    stimuli: [['sensory', 12, 50], ['hippocampus', 10, 50]],
  },
  casual: {
    label: '日常',
    pulses: { acetylcholine: 0.05 },
    stimuli: [['sensory', 8, 40]],
  },
};

/**
 * 事件 → 调质脉冲 + 脑区刺激 → 推进若干拍。
 * 强度由事件的情感强度缩放：同一类事件，越激烈注入越强。
 */
export function applyEventToBrain(brain, event, { ticks = 3 } = {}) {
  const type = event?.type ?? 'casual';
  const effect = EVENT_EFFECTS[type] ?? EVENT_EFFECTS.casual;
  const intensity = round(
    clamp(0.5 + Math.abs(event?.valence ?? 0) * 0.6 + (event?.arousal ?? 0) * 0.4, 0.5, 1.4),
    3,
  );

  const pulses = [];
  for (const [name, delta] of Object.entries(effect.pulses)) {
    const applied = round(delta * intensity, 4);
    brain.pulseModulator(name, applied);
    pulses.push({ name, delta: applied });
  }

  const stimuli = [];
  for (const [region, current, ms] of effect.stimuli) {
    const applied = round(current * intensity, 2);
    brain.stimulate(region, applied, { ms });
    stimuli.push({ region, current: applied, ms });
  }

  brain.tick(ticks);

  return {
    type,
    label: effect.label,
    intensity,
    pulses,
    stimuli,
    ticks,
  };
}
