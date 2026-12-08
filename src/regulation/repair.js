import { clamp, round } from '../core/util.js';
import { accountQuality, isAggressive, isApology } from '../perception/extract.js';

/**
 * 修复状态机：
 * normal --攻击性表述--> low_response
 * low_response --道歉--> pending_account
 * pending_account --归因充分--> normal (reset)
 * pending_account --说明不足--> low_response
 */
export function stepRepair({ repair, text, now, cfg }) {
  const state = repair.state;

  if (state === 'normal') {
    if (isAggressive(text)) {
      return {
        state: 'low_response',
        changed: true,
        reset: false,
        reason: 'aggression',
        quality: null,
        probability: null,
      };
    }
    return { state, changed: false, reset: false, reason: null, quality: null, probability: null };
  }

  if (state === 'low_response') {
    if (isApology(text)) {
      return {
        state: 'pending_account',
        changed: true,
        reset: false,
        reason: 'apology',
        quality: null,
        probability: null,
      };
    }
    return { state, changed: false, reset: false, reason: null, quality: null, probability: null };
  }

  // pending_account：需要“归因说明”，安抚不算
  const quality = accountQuality(text);
  const probability = round(clamp(
    cfg.repair.baseResetProbability + cfg.repair.qualityWeight * quality,
    0,
    0.95,
  ), 3);
  const enough = quality >= cfg.repair.minQuality;
  const passed = cfg.repair.stochastic ? Math.random() < probability : enough;

  if (passed) {
    return {
      state: 'normal',
      changed: true,
      reset: true,
      reason: 'account_given',
      quality,
      probability,
    };
  }

  return {
    state: 'low_response',
    changed: true,
    reset: false,
    reason: 'insufficient_account',
    quality,
    probability,
  };
}

export function repairSummary(repair) {
  const map = {
    normal: '正常',
    low_response: '低响应（等待道歉）',
    pending_account: '待归因说明',
  };
  return map[repair?.state] ?? '未知';
}
