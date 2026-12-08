import { gaussian, pickWeighted } from './rng.js';
import { applySpikeStdp } from './plasticity.js';

/**
 * 电子神经元类型（Izhikevich 简单模型）。
 * rs = 规则放电（兴奋），fs = 快速放电（抑制）。
 * 后续可加 ib（簇放电）、ch（高频）等，不影响接口。
 */
export const NEURON_TYPES = {
  rs: { a: 0.02, b: 0.2, c: -65, d: 8, inhibitory: false, label: '规则放电' },
  fs: { a: 0.1, b: 0.2, c: -65, d: 2, inhibitory: true, label: '快速放电（抑制）' },
};

/**
 * 构建网络：分配神经元、铺设突触、生成 CSR 索引。
 * 全部用 typed arrays，便于后续放大到十万级。
 */
export function buildNetwork(config, wiring, rng) {
  const regions = config.regions;
  const pools = [];
  let total = 0;
  for (const region of regions) {
    pools.push({ name: region.name, label: region.label, offset: total, size: region.size });
    total += region.size;
  }
  const poolByName = new Map(pools.map((pool) => [pool.name, pool]));

  const v = new Float32Array(total);
  const u = new Float32Array(total);
  const a = new Float32Array(total);
  const b = new Float32Array(total);
  const c = new Float32Array(total);
  const d = new Float32Array(total);
  const inhibitory = new Uint8Array(total);
  const tonic = new Float32Array(total);
  const neuronPool = new Uint8Array(total);

  const [tonicMin, tonicMax] = config.tonicRange;
  let index = 0;
  for (let poolIndex = 0; poolIndex < pools.length; poolIndex += 1) {
    const region = regions[poolIndex];
    const pool = pools[poolIndex];
    for (let i = 0; i < pool.size; i += 1, index += 1) {
      neuronPool[index] = poolIndex;
      const typeName = pickWeighted(rng, region.typeMix ?? { rs: 0.8, fs: 0.2 });
      const type = NEURON_TYPES[typeName] ?? NEURON_TYPES.rs;
      a[index] = type.a;
      b[index] = type.b;
      c[index] = type.c;
      d[index] = type.d;
      inhibitory[index] = type.inhibitory ? 1 : 0;
      v[index] = type.c + rng() * 8 - 4;
      u[index] = type.b * v[index];
      tonic[index] = tonicMin + rng() * (tonicMax - tonicMin);
    }
  }

  const maxDelay = Math.max(1, Math.round(config.maxDelayMs));
  const sourceList = [];
  const targetList = [];
  const weightList = [];
  const delayList = [];
  const signList = [];
  const plasticList = [];

  const connect = (fromPool, toPool, spec) => {
    const probability = spec.p ?? 0.01;
    const baseWeight = spec.weight ?? 4;
    const jitter = spec.jitter ?? 0.4;
    const delayMin = Math.max(1, spec.delay?.[0] ?? 1);
    const delayMax = Math.max(delayMin, spec.delay?.[1] ?? 3);
    const plastic = spec.plastic !== false;
    for (let i = 0; i < fromPool.size; i += 1) {
      const source = fromPool.offset + i;
      const sign = inhibitory[source] ? -1 : 1;
      for (let j = 0; j < toPool.size; j += 1) {
        if (source === toPool.offset + j) continue;
        if (rng() >= probability) continue;
        sourceList.push(source);
        targetList.push(toPool.offset + j);
        weightList.push(Math.max(0.1, baseWeight * (1 - jitter / 2 + rng() * jitter)));
        delayList.push(Math.min(maxDelay, delayMin + Math.floor(rng() * (delayMax - delayMin + 1))));
        signList.push(sign);
        plasticList.push(sign > 0 && plastic ? 1 : 0);
      }
    }
  };

  // 脑区内局部递归：每个神经元约 20–26 条局部连接，E/I 混在其中
  for (const pool of pools) {
    connect(pool, pool, {
      p: Math.min(0.12, 24 / pool.size),
      weight: 4,
      delay: [1, 2],
      jitter: 0.5,
    });
  }

  for (const spec of wiring) {
    const fromPool = poolByName.get(spec.from);
    const toPool = poolByName.get(spec.to);
    if (!fromPool || !toPool) throw new Error(`连接引用了未知脑区：${spec.from} -> ${spec.to}`);
    connect(fromPool, toPool, spec);
  }

  const synCount = sourceList.length;
  const synSource = Int32Array.from(sourceList);
  const synTarget = Int32Array.from(targetList);
  const synWeight = Float32Array.from(weightList);
  const synDelay = Uint16Array.from(delayList);
  const synSign = Int8Array.from(signList);
  const synPlastic = Uint8Array.from(plasticList);

  // 出边 CSR
  const outStart = new Int32Array(total + 1);
  for (let s = 0; s < synCount; s += 1) outStart[synSource[s] + 1] += 1;
  for (let i = 0; i < total; i += 1) outStart[i + 1] += outStart[i];
  const outSyn = new Int32Array(synCount);
  const outCursor = outStart.slice(0, total);
  for (let s = 0; s < synCount; s += 1) outSyn[outCursor[synSource[s]]++] = s;

  // 入边 CSR
  const inStart = new Int32Array(total + 1);
  for (let s = 0; s < synCount; s += 1) inStart[synTarget[s] + 1] += 1;
  for (let i = 0; i < total; i += 1) inStart[i + 1] += inStart[i];
  const inSyn = new Int32Array(synCount);
  const inCursor = inStart.slice(0, total);
  for (let s = 0; s < synCount; s += 1) inSyn[inCursor[synTarget[s]]++] = s;

  const ringSize = maxDelay + 1;

  return {
    total,
    pools,
    poolByName,
    neuronPool,
    v, u, a, b, c, d, inhibitory, tonic,
    synCount,
    synSource, synTarget, synWeight, synDelay, synSign, synPlastic,
    outStart, outSyn, inStart, inSyn,
    maxDelay,
    ringSize,
    ring: new Float32Array(ringSize * total),
    synInput: new Float32Array(total),
    spikes: new Uint8Array(total),
    spikeIdx: new Int32Array(total),
    spikeCount: 0,
    preTrace: new Float32Array(total),
    postTrace: new Float32Array(total),
    traceTauPre: config.plasticity?.tauPreMs ?? 20,
    traceTauPost: config.plasticity?.tauPostMs ?? 20,
    noiseAmp: config.noiseAmp ?? 0.7,
    rng,
    stepIndex: 0,
  };
}

/**
 * 推进一个仿真步（默认 0.5ms）。
 * 顺序：消费延迟电流 → 积分 → 检出脉冲 → 传播 → STDP → 痕迹衰减。
 */
export function stepNetwork(net, { dtMs, gains, external = null, plasticity = null }) {
  const { total, ring, ringSize } = net;

  // 1) 取出本步应到达的突触电流，并清空该行供下一圈使用
  const row = (net.stepIndex % ringSize) * total;
  const synInput = net.synInput;
  for (let i = 0; i < total; i += 1) {
    synInput[i] = ring[row + i];
    ring[row + i] = 0;
  }

  // 2) Izhikevich 积分
  const { v, u, a, b, c, d, tonic, spikes, spikeIdx } = net;
  let spikeCount = 0;
  spikes.fill(0);

  for (let i = 0; i < total; i += 1) {
    let vi = v[i];
    const ui = u[i];
    const drive = synInput[i]
      + (external ? external[i] : 0) * gains.inputGain
      + tonic[i] * gains.tonicGain
      + gaussian(net.rng) * net.noiseAmp * gains.noiseGain;

    vi += dtMs * (0.04 * vi * vi + 5 * vi + 140 - ui + drive);
    const nextU = ui + dtMs * (a[i] * (b[i] * vi - ui));

    if (vi >= 30) {
      v[i] = c[i];
      u[i] = nextU + d[i];
      spikes[i] = 1;
      spikeIdx[spikeCount] = i;
      spikeCount += 1;
    } else {
      v[i] = vi;
      u[i] = nextU;
    }
  }

  net.spikeCount = spikeCount;

  // 3) 传播：按轴突延迟写入未来某一行的环形缓冲
  if (spikeCount > 0) {
    const { outStart, outSyn, synDelay, synSign, synWeight, synTarget } = net;
    const inhGain = gains.inhGain;
    const synGain = gains.synGain;
    for (let s = 0; s < spikeCount; s += 1) {
      const neuron = spikeIdx[s];
      for (let k = outStart[neuron]; k < outStart[neuron + 1]; k += 1) {
        const synapseId = outSyn[k];
        const delay = synDelay[synapseId];
        const sign = synSign[synapseId];
        const factor = sign < 0 ? inhGain : 1;
        const rowTarget = ((net.stepIndex + delay) % ringSize) * total;
        ring[rowTarget + synTarget[synapseId]] += synWeight[synapseId] * sign * factor * synGain;
      }
    }
  }

  // 4) 可塑性（在本步痕迹衰减之前，用旧的时序关系）
  if (plasticity) applySpikeStdp(net, plasticity);

  // 5) 痕迹衰减
  const decayPre = Math.exp(-dtMs / net.traceTauPre);
  const decayPost = Math.exp(-dtMs / net.traceTauPost);
  const { preTrace, postTrace } = net;
  for (let i = 0; i < total; i += 1) {
    preTrace[i] *= decayPre;
    postTrace[i] *= decayPost;
  }

  net.stepIndex += 1;
  return spikeCount;
}
