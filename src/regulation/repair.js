import { clamp, round } from '../core/util.js';
import {
  accountQuality, hasAccountMarkers, isAggressive, isApology,
} from '../perception/extract.js';

/**
 * 修复状态机：
 * normal --攻击性表述--> low_response
 * low_response --继续攻击--> low_response (escalation)
 * low_response --道歉+充分归因--> normal (one-shot reset)
 * low_response --单纯道歉--> pending_account
 * pending_account --归因充分--> normal (reset)
 * pending_account --说明不足/继续攻击--> low_response
 */
export function stepRepair({
  repair, text, now, cfg, cues = null, breachCount = 0,
}) {
  const state = repair.state;
  const breaches = Math.max(0, Number(breachCount ?? repair.breachCount ?? 0));
  // 重复违约时温和抬高归因门槛，但封顶 0.75，永不造成永久死锁
  const baseMinQuality = cfg.repair?.minQuality ?? 0.35;
  const extraDifficulty = breaches > 1 ? Math.min(0.4, 0.1 * (breaches - 1)) : 0;
  const effectiveMinQuality = round(Math.min(0.75, baseMinQuality + extraDifficulty), 3);

  if (state === 'normal') {
    if (isAggressive(text, cues)) {
      return {
        state: 'low_response',
        changed: true,
        reset: false,
        reason: 'aggression',
        escalation: 0,
        breachCount: breaches + 1,
        effectiveMinQuality,
        quality: null,
        probability: null,
      };
    }
    return {
      state,
      changed: false,
      reset: false,
      reason: null,
      escalation: 0,
      breachCount: breaches,
      effectiveMinQuality,
      quality: null,
      probability: null,
    };
  }

  if (state === 'low_response') {
    if (isAggressive(text, cues)) {
      const escalation = (repair.attempts ?? 0) + 1;
      return {
        state: 'low_response',
        changed: true,
        reset: false,
        reason: 'escalation',
        escalation,
        breachCount: breaches + 1,
        effectiveMinQuality,
        quality: null,
        probability: null,
      };
    }
    if (isApology(text)) {
      const quality = accountQuality(text);
      const probability = round(clamp(
        cfg.repair.baseResetProbability + cfg.repair.qualityWeight * quality,
        0,
        0.95,
      ), 3);
      // 同一条消息里既有诚恳道歉又有明确归因说明：允许一步复位
      const hasAccount = hasAccountMarkers(text) && quality >= effectiveMinQuality;
      const passedOneShot = cfg.repair.stochastic
        ? (hasAccount && Math.random() < probability)
        : hasAccount;
      if (passedOneShot) {
        return {
          state: 'normal',
          changed: true,
          reset: true,
          reason: 'apology_with_account',
          escalation: 0,
          breachCount: breaches,
          effectiveMinQuality,
          quality,
          probability,
        };
      }
      return {
        state: 'pending_account',
        changed: true,
        reset: false,
        reason: 'apology',
        escalation: 0,
        breachCount: breaches,
        effectiveMinQuality,
        quality: null,
        probability: null,
      };
    }
    return {
      state,
      changed: false,
      reset: false,
      reason: null,
      escalation: 0,
      breachCount: breaches,
      effectiveMinQuality,
      quality: null,
      probability: null,
    };
  }

  // pending_account：若再次攻击则升级回退；否则需要“归因说明”，安抚不算
  if (isAggressive(text, cues)) {
    const escalation = (repair.attempts ?? 0) + 1;
    return {
      state: 'low_response',
      changed: true,
      reset: false,
      reason: 'escalation',
      escalation,
      breachCount: breaches + 1,
      effectiveMinQuality,
      quality: null,
      probability: null,
    };
  }

  const quality = accountQuality(text);
  const probability = round(clamp(
    cfg.repair.baseResetProbability + cfg.repair.qualityWeight * quality,
    0,
    0.95,
  ), 3);
  const enough = quality >= effectiveMinQuality;
  const passed = cfg.repair.stochastic ? Math.random() < probability : enough;

  if (passed) {
    return {
      state: 'normal',
      changed: true,
      reset: true,
      reason: 'account_given',
      escalation: 0,
      breachCount: breaches,
      effectiveMinQuality,
      quality,
      probability,
    };
  }

  return {
    state: 'low_response',
    changed: true,
    reset: false,
    reason: 'insufficient_account',
    escalation: 0,
    breachCount: breaches,
    effectiveMinQuality,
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
