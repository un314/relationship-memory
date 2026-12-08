import { round } from '../core/util.js';

/**
 * 临界性监测：网络是否停在「混沌边缘」。
 * - 分支比 σ：相邻两步活动量回归斜率，σ≈1 表示临界。
 * - 神经雪崩：从静息到静息的一段连续活动，规模分布应为幂律。
 * 骨架版只做统计，不做幂律拟合。
 */
export class CriticalityMonitor {
  constructor({ windowSteps = 4000, maxAvalanches = 500 } = {}) {
    this.windowSteps = windowSteps;
    this.maxAvalanches = maxAvalanches;
    this.counts = new Float32Array(windowSteps);
    this.cursor = 0;
    this.filled = 0;
    this.inAvalanche = false;
    this.avalancheSize = 0;
    this.avalancheSizes = [];
  }

  /** 每个仿真步调用一次，active = 该步放电神经元数。 */
  record(active) {
    this.counts[this.cursor] = active;
    this.cursor = (this.cursor + 1) % this.windowSteps;
    if (this.filled < this.windowSteps) this.filled += 1;

    if (active > 0) {
      if (!this.inAvalanche) {
        this.inAvalanche = true;
        this.avalancheSize = 0;
      }
      this.avalancheSize += active;
      return;
    }
    if (this.inAvalanche) {
      this.avalancheSizes.push(this.avalancheSize);
      if (this.avalancheSizes.length > this.maxAvalanches) this.avalancheSizes.shift();
      this.inAvalanche = false;
      this.avalancheSize = 0;
    }
  }

  stats() {
    const n = this.filled;
    if (n < 3) {
      return {
        sigma: 0, samples: n, activeSteps: 0, avalanches: 0,
        meanSize: 0, maxSize: 0, meanActive: 0,
      };
    }

    const ordered = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const index = (this.cursor - n + i + this.windowSteps) % this.windowSteps;
      ordered[i] = this.counts[index];
    }

    let numerator = 0;
    let denominator = 0;
    let sum = 0;
    let activeSteps = 0;
    for (let i = 0; i < n - 1; i += 1) {
      const a = ordered[i];
      sum += a;
      if (a <= 0) continue;
      activeSteps += 1;
      numerator += ordered[i + 1] * a;
      denominator += a * a;
    }

    const sizes = this.avalancheSizes;
    const meanSize = sizes.length
      ? sizes.reduce((acc, size) => acc + size, 0) / sizes.length
      : 0;

    return {
      sigma: denominator > 0 ? round(numerator / denominator, 3) : 0,
      samples: n,
      activeSteps,
      avalanches: sizes.length,
      meanSize: round(meanSize, 2),
      maxSize: sizes.length ? Math.max(...sizes) : 0,
      meanActive: round(sum / n, 2),
    };
  }

  reset() {
    this.counts.fill(0);
    this.cursor = 0;
    this.filled = 0;
    this.inAvalanche = false;
    this.avalancheSize = 0;
    this.avalancheSizes = [];
  }
}
