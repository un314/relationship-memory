import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, deepMerge } from '../core/config.js';

/**
 * 脑区模板：对应 12 个功能回路，规模可在 config/brain.json 里放大。
 * 这是骨架，不是解剖学复刻；后续按真实连接矩阵替换。
 */
export const DEFAULT_REGIONS = [
  { name: 'sensory', label: '感觉皮层', size: 400, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'thalamus', label: '丘脑', size: 260, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'amygdala', label: '杏仁核', size: 300, typeMix: { rs: 0.75, fs: 0.25 } },
  { name: 'insula', label: '脑岛', size: 200, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'hippocampus', label: '海马', size: 420, typeMix: { rs: 0.85, fs: 0.15 } },
  { name: 'prefrontal', label: '前额叶', size: 520, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'acc', label: '前扣带', size: 180, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'striatum', label: '纹状体', size: 300, typeMix: { rs: 0.75, fs: 0.25 } },
  { name: 'hypothalamus', label: '下丘脑', size: 140, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'brainstem', label: '脑干唤醒', size: 160, typeMix: { rs: 0.8, fs: 0.2 } },
  { name: 'dmn', label: '默认模式网络', size: 380, typeMix: { rs: 0.85, fs: 0.15 } },
  { name: 'motor', label: '运动表达', size: 260, typeMix: { rs: 0.85, fs: 0.15 } },
];

/**
 * 默认连接：只写主干通路，稀疏很重要。
 * p = 连接概率，weight = 突触基础权重，delay = 轴突延迟范围（ms）。
 * 抑制性神经元自动输出负号，同一份规则不用分开写。
 */
export const DEFAULT_WIRING = [
  { from: 'brainstem', to: 'thalamus', p: 0.02, weight: 4.5, delay: [1, 2] },
  { from: 'thalamus', to: 'sensory', p: 0.03, weight: 5, delay: [1, 2] },
  { from: 'thalamus', to: 'prefrontal', p: 0.01, weight: 3, delay: [2, 4] },
  { from: 'sensory', to: 'thalamus', p: 0.01, weight: 2.5, delay: [1, 2] },
  { from: 'sensory', to: 'amygdala', p: 0.012, weight: 4.5, delay: [1, 3] },
  { from: 'sensory', to: 'insula', p: 0.012, weight: 4, delay: [1, 3] },
  { from: 'sensory', to: 'hippocampus', p: 0.008, weight: 3.5, delay: [2, 4] },
  { from: 'sensory', to: 'prefrontal', p: 0.01, weight: 3.5, delay: [2, 4] },
  { from: 'sensory', to: 'striatum', p: 0.008, weight: 3.5, delay: [2, 4] },
  { from: 'insula', to: 'amygdala', p: 0.01, weight: 3.5, delay: [1, 3] },
  { from: 'amygdala', to: 'insula', p: 0.006, weight: 2.5, delay: [2, 4] },
  { from: 'amygdala', to: 'hypothalamus', p: 0.02, weight: 5.5, delay: [1, 3] },
  { from: 'amygdala', to: 'brainstem', p: 0.015, weight: 4.5, delay: [1, 3] },
  { from: 'amygdala', to: 'prefrontal', p: 0.008, weight: 3, delay: [2, 4] },
  { from: 'prefrontal', to: 'amygdala', p: 0.012, weight: 4, delay: [2, 4] },
  { from: 'prefrontal', to: 'acc', p: 0.01, weight: 3.5, delay: [1, 3] },
  { from: 'acc', to: 'prefrontal', p: 0.01, weight: 3.5, delay: [1, 3] },
  { from: 'acc', to: 'striatum', p: 0.008, weight: 3, delay: [2, 4] },
  { from: 'prefrontal', to: 'striatum', p: 0.008, weight: 3.5, delay: [2, 4] },
  { from: 'prefrontal', to: 'motor', p: 0.008, weight: 4, delay: [2, 4] },
  { from: 'prefrontal', to: 'dmn', p: 0.006, weight: 2.5, delay: [3, 5] },
  { from: 'dmn', to: 'prefrontal', p: 0.006, weight: 2.5, delay: [3, 5] },
  { from: 'hippocampus', to: 'prefrontal', p: 0.008, weight: 3.5, delay: [2, 4] },
  { from: 'hippocampus', to: 'dmn', p: 0.008, weight: 3, delay: [2, 4] },
  { from: 'dmn', to: 'hippocampus', p: 0.008, weight: 3, delay: [2, 4] },
  { from: 'striatum', to: 'motor', p: 0.008, weight: 4, delay: [2, 4] },
  { from: 'striatum', to: 'brainstem', p: 0.006, weight: 2.5, delay: [2, 4] },
  { from: 'hypothalamus', to: 'brainstem', p: 0.015, weight: 3.5, delay: [1, 3] },
  { from: 'hypothalamus', to: 'insula', p: 0.006, weight: 2.5, delay: [2, 4] },
  { from: 'brainstem', to: 'hypothalamus', p: 0.01, weight: 3, delay: [1, 3] },
];

export const DEFAULT_BRAIN_CONFIG = {
  seed: 42,
  dtMs: 0.5,
  substeps: 40,
  maxDelayMs: 8,
  noiseAmp: 0.7,
  tonicRange: [3.2, 4.4],
  plasticity: {
    enabled: true,
    aPlus: 0.006,
    aMinus: 0.008,
    wMax: 14,
    wMin: 0.2,
    tauPreMs: 20,
    tauPostMs: 20,
    learningRate: 1,
  },
  homeostasis: {
    enabled: true,
    targetHz: 6,
    strength: 0.08,
    minFactor: 0.8,
    maxFactor: 1.2,
    everyTicks: 5,
  },
  criticality: {
    windowSteps: 4000,
    maxAvalanches: 500,
  },
  modulators: {
    dopamine: 0.45,
    norepinephrine: 0.35,
    serotonin: 0.5,
    acetylcholine: 0.4,
    oxytocin: 0.5,
    cortisol: 0.3,
  },
  regions: DEFAULT_REGIONS,
  wiring: DEFAULT_WIRING,
};

/** 读 config/brain.json（存在则覆盖默认），再叠加调用方传入的覆盖。 */
export function loadBrainConfig(overrides = {}) {
  const filePath = path.join(PROJECT_ROOT, 'config', 'brain.json');
  let fileConfig = {};
  if (fs.existsSync(filePath)) {
    fileConfig = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  const merged = deepMerge(deepMerge(DEFAULT_BRAIN_CONFIG, fileConfig), overrides);
  return merged;
}
