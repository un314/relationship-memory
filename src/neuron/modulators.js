import { clamp, round } from '../core/util.js';

/**
 * 六种神经调质：不改结论，改整个网络的增益、时间常数与可塑性。
 * 这是「情绪影响理性」在神经元层的落点。
 */
export const MODULATORS = {
  dopamine: {
    label: '多巴胺',
    role: '奖赏预测误差 → 可塑性学习率',
    baseline: 0.45,
    decayMs: 6000,
  },
  norepinephrine: {
    label: '去甲肾上腺素',
    role: '唤醒增益 → 输入放大与兴奋性',
    baseline: 0.35,
    decayMs: 2500,
  },
  serotonin: {
    label: '血清素',
    role: '耐心与时间视野 → 延迟尺度',
    baseline: 0.5,
    decayMs: 12000,
  },
  acetylcholine: {
    label: '乙酰胆碱',
    role: '注意与显著性 → 输入聚焦',
    baseline: 0.4,
    decayMs: 4000,
  },
  oxytocin: {
    label: '催产素',
    role: '社会信任 → 社会脑区增益',
    baseline: 0.5,
    decayMs: 20000,
  },
  cortisol: {
    label: '皮质醇',
    role: '慢性压力 → 抑制与噪声升高，压低可塑性',
    baseline: 0.3,
    decayMs: 30000,
  },
};

export class ModulatorSystem {
  constructor(overrides = {}) {
    this.values = {};
    this.baselines = {};
    for (const [name, spec] of Object.entries(MODULATORS)) {
      const value = overrides[name] ?? spec.baseline;
      this.values[name] = clamp(Number(value), 0, 1);
      this.baselines[name] = spec.baseline;
    }
  }

  get(name) {
    return this.values[name] ?? 0;
  }

  set(name, value) {
    if (!(name in this.values)) throw new Error(`未知调质：${name}`);
    this.values[name] = clamp(Number(value), 0, 1);
    return this.values[name];
  }

  pulse(name, delta) {
    return this.set(name, this.get(name) + Number(delta));
  }

  /** 调质向基线回归；时间常数越大，情绪越「粘」。 */
  step(dtMs) {
    for (const name of Object.keys(this.values)) {
      const spec = MODULATORS[name];
      const baseline = this.baselines[name];
      const rate = 1 - Math.exp(-dtMs / spec.decayMs);
      this.values[name] += (baseline - this.values[name]) * rate;
    }
  }

  /** 派生增益：给神经元网络用的实际参数。 */
  get gains() {
    const ne = this.get('norepinephrine');
    const da = this.get('dopamine');
    const ach = this.get('acetylcholine');
    const oxt = this.get('oxytocin');
    const ser = this.get('serotonin');
    const cort = this.get('cortisol');
    return {
      inputGain: 1 + 0.6 * (ne - 0.35) + 0.5 * (ach - 0.4),
      tonicGain: 1 + 0.5 * (ne - 0.35),
      synGain: 1 + 0.35 * (ne - 0.35) + 0.2 * (oxt - 0.5),
      inhGain: 1 + 0.8 * Math.max(0, cort - 0.3),
      noiseGain: 1 + 1.5 * Math.max(0, cort - 0.3),
      learningRate: 0.4 + 1.6 * da,
      patience: 0.5 + 1.5 * ser,
      socialGain: 0.5 + oxt,
      attention: ach,
    };
  }

  snapshot() {
    return Object.entries(this.values).map(([name, value]) => ({
      name,
      label: MODULATORS[name].label,
      role: MODULATORS[name].role,
      value: round(value, 3),
      baseline: this.baselines[name],
    }));
  }
}
