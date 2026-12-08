/**
 * 确定性伪随机数：同一 seed 必须完全复现同一条轨迹。
 * 网络构建与噪声都只用这里，禁止调用 Math.random。
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 标准正态分布（Box-Muller）。用于内感受噪声。 */
export function gaussian(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 按权重表挑一个键，用于神经元类型配比。 */
export function pickWeighted(rng, mix) {
  const entries = Object.entries(mix);
  let roll = rng();
  for (const [key, share] of entries) {
    if (roll < share) return key;
    roll -= share;
  }
  return entries[entries.length - 1][0];
}
