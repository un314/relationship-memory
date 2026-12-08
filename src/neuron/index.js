export { Brain } from './brain.js';
export { buildNetwork, stepNetwork, NEURON_TYPES } from './network.js';
export { ModulatorSystem, MODULATORS } from './modulators.js';
export { CriticalityMonitor } from './criticality.js';
export { applySpikeStdp, homeostaticScale } from './plasticity.js';
export { readInteroception, interoceptionText } from './readout.js';
export { applyEventToBrain, EVENT_EFFECTS } from './bridge.js';
export { EngramIndex, sparseCode } from '../memory/encode/engram.js';
export {
  loadBrainConfig,
  DEFAULT_BRAIN_CONFIG,
  DEFAULT_REGIONS,
  DEFAULT_WIRING,
} from './config.js';
export { mulberry32, gaussian, pickWeighted } from './rng.js';
