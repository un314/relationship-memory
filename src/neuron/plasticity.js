/**
 * 可塑性：STDP + 稳态缩放。
 * STDP 决定「谁和谁连得更紧」，稳态决定「整体别烧起来或死掉」。
 */

/**
 * 脉冲时序依赖可塑性。
 * 调用时机：本步完成积分与传播后、痕迹衰减前。
 * - 本神经元放电时，看入边来源的 pre 痕迹 → 增强（LTP）
 * - 看它指向目标的 post 痕迹 → 削弱（LTD）
 * - 最后才给自己痕迹 +1，保证同一步的两个神经元不会互相「预知」
 */
export function applySpikeStdp(net, params) {
  const { aPlus, aMinus, wMax, wMin, learningRate = 1 } = params;
  const {
    spikeIdx, spikeCount, inStart, inSyn, outStart, outSyn,
    synSource, synTarget, synWeight, synPlastic, preTrace, postTrace,
  } = net;

  for (let s = 0; s < spikeCount; s += 1) {
    const neuron = spikeIdx[s];

    for (let k = inStart[neuron]; k < inStart[neuron + 1]; k += 1) {
      const synapseId = inSyn[k];
      if (!synPlastic[synapseId]) continue;
      const pre = preTrace[synSource[synapseId]];
      if (pre < 1e-4) continue;
      const next = synWeight[synapseId] + aPlus * pre * learningRate;
      synWeight[synapseId] = next > wMax ? wMax : next;
    }

    for (let k = outStart[neuron]; k < outStart[neuron + 1]; k += 1) {
      const synapseId = outSyn[k];
      if (!synPlastic[synapseId]) continue;
      const post = postTrace[synTarget[synapseId]];
      if (post < 1e-4) continue;
      const next = synWeight[synapseId] - aMinus * post * learningRate;
      synWeight[synapseId] = next < wMin ? wMin : next;
    }
  }

  for (let s = 0; s < spikeCount; s += 1) {
    const neuron = spikeIdx[s];
    preTrace[neuron] += 1;
    postTrace[neuron] += 1;
  }
}

/**
 * 稳态突触缩放：放电率高于目标就整体压权重，低于目标就抬。
 * 只动兴奋性、可塑性突触，抑制性突触保持固定，避免 E/I 失衡。
 */
export function homeostaticScale(net, pools, rates, opts = {}) {
  const {
    targetHz = 6,
    strength = 0.08,
    minFactor = 0.8,
    maxFactor = 1.2,
  } = opts;
  const { outStart, outSyn, synWeight, synSign, synPlastic } = net;

  for (const pool of pools) {
    const rate = rates.get(pool.name) ?? 0;
    let factor = 1 + strength * ((targetHz - rate) / targetHz);
    if (factor < minFactor) factor = minFactor;
    if (factor > maxFactor) factor = maxFactor;
    if (Math.abs(factor - 1) < 1e-6) continue;

    for (let i = 0; i < pool.size; i += 1) {
      const neuron = pool.offset + i;
      for (let k = outStart[neuron]; k < outStart[neuron + 1]; k += 1) {
        const synapseId = outSyn[k];
        if (synSign[synapseId] < 0 || !synPlastic[synapseId]) continue;
        const next = synWeight[synapseId] * factor;
        synWeight[synapseId] = next < 0.05 ? 0.05 : next > 14 ? 14 : next;
      }
    }
  }
}
