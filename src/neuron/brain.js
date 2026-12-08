import { clamp, round } from '../core/util.js';
import { mulberry32 } from './rng.js';
import { buildNetwork, stepNetwork } from './network.js';
import { homeostaticScale } from './plasticity.js';
import { ModulatorSystem } from './modulators.js';
import { CriticalityMonitor } from './criticality.js';
import { loadBrainConfig } from './config.js';

/**
 * 电子神经元脑：骨架版本。
 * 负责组装网络、推进时间、接收刺激与调质、产出可观测快照。
 * 语言仍然交给 LLM；这里只产出「体内状态」。
 */
export class Brain {
  constructor(options = {}) {
    this.config = options.config ?? loadBrainConfig(options.overrides ?? {});
    this.rng = mulberry32(this.config.seed);
    this.net = buildNetwork(this.config, this.config.wiring ?? [], this.rng);
    this.modulators = new ModulatorSystem(this.config.modulators);
    this.criticality = new CriticalityMonitor(this.config.criticality);

    this.pools = this.net.pools;
    this.rates = new Map(this.pools.map((pool) => [pool.name, 0]));
    this.stimuli = [];
    this.tickIndex = 0;
    this.timeMs = 0;
    this.lastTickSpikes = 0;
    this.scratch = new Float32Array(this.net.total);
    this.poolSpikes = new Int32Array(this.pools.length);
    this.homeostasisCountdown = this.config.homeostasis?.everyTicks ?? 5;
    this.tickMs = this.config.dtMs * this.config.substeps;
  }

  get neuronCount() {
    return this.net.total;
  }

  get synapseCount() {
    return this.net.synCount;
  }

  setModulator(name, value) {
    return this.modulators.set(name, value);
  }

  pulseModulator(name, delta) {
    return this.modulators.pulse(name, delta);
  }

  getModulator(name) {
    return this.modulators.get(name);
  }

  /** 给某个脑区注入外部电流；持续 ms 毫秒后自动撤掉。 */
  stimulate(regionName, current, { ms = 20 } = {}) {
    const pool = this.net.poolByName.get(regionName);
    if (!pool) throw new Error(`未知脑区：${regionName}`);
    const steps = Math.max(1, Math.round(ms / this.config.dtMs));
    this.stimuli.push({ offset: pool.offset, size: pool.size, current, remaining: steps });
    return this;
  }

  tick(times = 1) {
    for (let i = 0; i < times; i += 1) this.runTick();
    return this.snapshot();
  }

  runTick() {
    const { dtMs, substeps } = this.config;
    const net = this.net;
    let tickSpikes = 0;
    this.poolSpikes.fill(0);

    for (let step = 0; step < substeps; step += 1) {
      // 外部刺激（每步重算，避免衰减残留）
      this.scratch.fill(0);
      for (let i = this.stimuli.length - 1; i >= 0; i -= 1) {
        const stim = this.stimuli[i];
        for (let j = 0; j < stim.size; j += 1) this.scratch[stim.offset + j] += stim.current;
        stim.remaining -= 1;
        if (stim.remaining <= 0) this.stimuli.splice(i, 1);
      }

      const gains = this.modulators.gains;
      const plasticity = this.config.plasticity?.enabled
        ? {
            ...this.config.plasticity,
            learningRate: (this.config.plasticity.learningRate ?? 1)
              * gains.learningRate
              * (1 - 0.6 * this.modulators.get('cortisol')),
          }
        : null;

      stepNetwork(net, { dtMs, gains, external: this.scratch, plasticity });
      tickSpikes += net.spikeCount;

      for (let k = 0; k < net.spikeCount; k += 1) {
        this.poolSpikes[net.neuronPool[net.spikeIdx[k]]] += 1;
      }

      this.criticality.record(net.spikeCount);
      this.modulators.step(dtMs);
      this.timeMs += dtMs;
    }

    // 每个思考节拍更新一次脑区放电率（指数滑动平均，单位 Hz）
    for (let i = 0; i < this.pools.length; i += 1) {
      const pool = this.pools[i];
      const hz = this.poolSpikes[i] / Math.max(1, pool.size) / (this.tickMs / 1000);
      const previous = this.rates.get(pool.name) ?? hz;
      this.rates.set(pool.name, previous * 0.7 + hz * 0.3);
    }

    this.tickIndex += 1;
    this.lastTickSpikes = tickSpikes;

    this.homeostasisCountdown -= 1;
    if (this.config.homeostasis?.enabled && this.homeostasisCountdown <= 0) {
      homeostaticScale(net, this.pools, this.rates, this.config.homeostasis);
      this.homeostasisCountdown = this.config.homeostasis.everyTicks ?? 5;
    }
  }

  /** 从脑区放电率读出一个粗略的情感向量；后续会被真正的读出层替换。 */
  readout() {
    const rate = (name) => this.rates.get(name) ?? 0;
    const norm = (hz) => clamp(hz / 20, 0, 1);
    // 静息参考：与目标放电率对齐，避免"什么都均匀时读出偏负"的系统性偏置
    const reference = 0.3;
    const dev = (name) => clamp(norm(rate(name)) - reference, -1, 1);
    const ne = this.modulators.get('norepinephrine');
    const da = this.modulators.get('dopamine');
    const cortisol = this.modulators.get('cortisol');

    const arousal = clamp(
      0.15 + 0.7 * norm(rate('brainstem')) + 0.5 * norm(rate('amygdala')) + 0.25 * (ne - 0.35),
      0,
      1,
    );
    const rawValence = 1.2 * (
      dev('striatum')
      + 0.6 * dev('prefrontal')
      - 1.2 * dev('amygdala')
      - 0.8 * dev('insula')
    ) + 0.3 * (da - 0.45);
    const valence = Math.tanh(rawValence);
    const dominance = clamp(
      0.5 + 0.6 * (dev('prefrontal') - dev('amygdala')) - 0.3 * (cortisol - 0.3),
      0,
      1,
    );

    return {
      v: round(valence, 3),
      a: round(arousal, 3),
      d: round(dominance, 3),
      note: '骨架读出：仅为脑区放电率的线性映射，后续替换为真实读出层',
    };
  }

  snapshot() {
    return {
      tick: this.tickIndex,
      timeMs: round(this.timeMs, 1),
      neurons: this.net.total,
      synapses: this.net.synCount,
      lastTickSpikes: this.lastTickSpikes,
      regions: this.pools.map((pool) => ({
        name: pool.name,
        label: pool.label,
        size: pool.size,
        rateHz: round(this.rates.get(pool.name) ?? 0, 2),
      })),
      modulators: this.modulators.snapshot(),
      criticality: this.criticality.stats(),
      affective: this.readout(),
    };
  }

  /**
   * 导出紧凑 JSON 快照（约 <1KB），用于跨进程持久化体内调质、脑区放电率、节拍与稳态计数。
   */
  exportSnapshot() {
    const modulators = {};
    for (const [name, value] of Object.entries(this.modulators.values)) {
      modulators[name] = round(value, 5);
    }
    const rates = {};
    for (const pool of this.pools) {
      rates[pool.name] = round(this.rates.get(pool.name) ?? 0, 4);
    }
    return {
      version: 1,
      seed: this.config.seed,
      tickIndex: this.tickIndex,
      timeMs: round(this.timeMs, 2),
      lastTickSpikes: this.lastTickSpikes,
      homeostasisCountdown: this.homeostasisCountdown,
      modulators,
      rates,
    };
  }

  /**
   * 从持久化快照恢复神经元脑的调质、脑区放电率、节拍与稳态状态。
   */
  importSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return false;
    if (Number.isFinite(Number(snap.tickIndex))) {
      this.tickIndex = Math.max(0, Math.floor(Number(snap.tickIndex)));
    }
    if (Number.isFinite(Number(snap.timeMs))) {
      this.timeMs = Math.max(0, Number(snap.timeMs));
    }
    if (Number.isFinite(Number(snap.lastTickSpikes))) {
      this.lastTickSpikes = Math.max(0, Math.floor(Number(snap.lastTickSpikes)));
    }
    if (Number.isFinite(Number(snap.homeostasisCountdown))) {
      this.homeostasisCountdown = Math.max(0, Math.floor(Number(snap.homeostasisCountdown)));
    }
    if (snap.modulators && typeof snap.modulators === 'object') {
      for (const [name, value] of Object.entries(snap.modulators)) {
        if (name in this.modulators.values && Number.isFinite(Number(value))) {
          this.modulators.set(name, Number(value));
        }
      }
    }
    if (snap.rates && typeof snap.rates === 'object') {
      for (const pool of this.pools) {
        const rate = snap.rates[pool.name];
        if (Number.isFinite(Number(rate))) {
          this.rates.set(pool.name, Math.max(0, Number(rate)));
        }
      }
    }
    return true;
  }
}
