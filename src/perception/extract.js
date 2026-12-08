import { clamp, round } from '../core/util.js';

/**
 * 感知层：只回答「这句话里能观察到什么」。
 * 输出的是线索（褒贬、强度、确定度、归因指向、规范线索、目标线索），
 * 不输出 VAD、不判断情绪、不决定状态。情绪由评价层合成，再由情感层推导。
 */

const POSITIVE = {
  开心: 0.8, 高兴: 0.7, 喜欢: 0.6, 谢谢: 0.4, 爱: 0.9, 棒: 0.8, 舒服: 0.5,
  升职: 0.8, 顺利: 0.5, 幸福: 0.8, 笑: 0.35, 放心: 0.4, 期待: 0.5,
  踏实: 0.5, 满足: 0.6, 默契: 0.5,
};

const NEGATIVE = {
  难过: -0.8, 伤心: -0.8, 生气: -0.8, 烦: -0.7, 讨厌: -0.9, 累: -0.4,
  失望: -0.75, 痛: -0.6, 崩溃: -0.9, 焦虑: -0.65, 怕: -0.6, 火大: -0.85,
  憋屈: -0.7, 被骂: -0.7, 不喜欢: -0.85, 滚: -0.95, 闭嘴: -0.9, 废物: -0.95,
  孤独: -0.7, 委屈: -0.7, 压力: -0.5, 失眠: -0.55, 笨: -0.7, 蠢: -0.75,
};

const INTENSIFIERS = ['非常', '太', '特别', '很', '真的', '超级', '极其'];
const LOW_DOMINANCE = ['可能', '也许', '不知道', '随便', '都行', '不确定', '怕', '大概'];
const HIGH_DOMINANCE = ['我要', '必须', '决定', '一定', '不要', '我会'];
const ACCOUNT_MARKERS = [
  '因为', '由于', '当时', '那时候', '我那天', '心情', '压力', '被骂',
  '委屈', '憋屈', '状态不好', '迁怒', '不是针对你', '后来想想',
  '刚才', '太急', '故障', '把火撒', '失控', '冲动', '出气', '冷静',
];

// 确定度线索：只记录“说话有多笃定”，不把笃定等同于情绪强度。
const CERTAIN_HIGH = ['一定', '肯定', '从来', '每次', '总是', '根本', '明明', '就是'];
const CERTAIN_LOW = ['可能', '也许', '好像', '大概', '似乎', '不太确定', '说不清'];

// 归因线索：这件事被归给谁——自己、对方、还是外部处境。
const AGENCY_SELF = ['我', '咱', '我自己'];
const AGENCY_OTHER = ['你', '他', '她', '你们', '他们'];
const AGENCY_CIRCUMSTANCE = ['公司', '老板', '天气', '环境', '运气', '突然', '没办法', '被迫'];

// 规范线索：应然/公平/承诺被违背的痕迹。
const NORM_MARKERS = ['应该', '不该', '凭什么', '公平', '过分', '欺负', '辜负',
  '答应', '说话不算', '理所当然', '对不起', '抱歉'];
// 目标线索：想要/避免/失去的痕迹。
const GOAL_MARKERS = ['想要', '希望', '期待', '需要', '不想', '害怕失去', '失去', '必须'];

export const TARGET_TYPES = ['ai', 'self', 'third_party', 'task', 'general'];

const TASK_TARGET = /(bug|报错|异常|代码|逻辑|接口|脚本|方法|方案|功能|需求|文档|配置|环境|测试|编译|部署|程序|系统|这行|这段|这个思路|这个办法|流程|项目|故障)/i;
const THIRD_PARTY_TARGET = /(客户|老板|领导|上司|同事|甲方|乙方|产品经理|运营|老师|同学|室友|邻居|房东|物业|客服|爸|妈|家人|亲戚|前任|他们|她们|那个人|别人)/;
const SELF_TARGET = /(整个人|心里|头疼|失眠|焦虑|委屈|撑不住|崩溃|难过|伤心|孤独|我今天|我自己)/;

// 明确指向 AI 的人身攻击、排斥或敌意
const AI_HOSTILITY = /(你真是废物|你就是废物|你太废|废物|滚出去|滚开|你滚|^滚[！!。.\s]*$|闭嘴|讨厌你|不喜欢你|别理我|不想跟你|不理你|烦死你|听不懂人话|你根本没用|你真没用|你好蠢|你真蠢|你真笨|别烦我|凶我|真让我火大)/;
// 东亚式情感勒索：表面“为你好”包装 + 贬低/控制越界
const GUILT_TRIP_SURFACE = /(为了你好|为你好|都是为你|替你着想|关心你才|爱你才|对你好才|嫌弃你才|严厉是为)/;
const GUILT_TRIP_BELITTLE = /(骂你|说你|批评你|怎么这么笨|这么笨|笨|蠢|没用|废物|不懂事|不争气|太差|丢人|长点心|听话|就得听我的)/;

const AGGRESSION = /(滚|闭嘴|讨厌你|不喜欢你|废物|别理我|烦死|不想跟你|听不懂人话|你根本没用|别烦我|真让我火大)/;
const APOLOGY = /(对不起|抱歉|我错了|我道歉|是我不对)/;
const CONFLICT = /(吵架|吵了|生气|讨厌|火大|烦死|失望|不想理|不喜欢你|滚|闭嘴|废物|凶我|别理我|不想跟你|听不懂人话|别烦我)/;
const PROMISE = /(答应|保证|我会|承诺|一定)/;
const HELP = /(帮我|怎么办|求助|教教我|不会做|不知道该怎么)/;
const DISCLOSURE = /(其实我|告诉你|秘密|小时候|从来没|第一次说|说实话)/;
const FILLER = /^(嗯+|哦+|好+|在吗|嗨+|你好|hi|hello|ok|好的|收到)[。！？!?.\s]*$/i;

function countHits(list, raw) {
  return list.filter((word) => raw.includes(word)).length;
}

function detectGuiltTrip(raw) {
  return GUILT_TRIP_SURFACE.test(raw) && GUILT_TRIP_BELITTLE.test(raw);
}

/**
 * 目标消歧：分辨情绪/反馈指向的是 AI 本身、用户自己、第三方、具体任务/代码，还是一般境况。
 */
export function resolveTarget(text) {
  const raw = String(text ?? '');
  const guiltTrip = detectGuiltTrip(raw);
  if (guiltTrip) return raw.includes('你') ? 'ai' : 'general';
  if (AI_HOSTILITY.test(raw)) return 'ai';

  // 中文“你根本不知道 + 第三方”属于向 AI 倾诉第三方糟心事，而非攻击 AI
  if (THIRD_PARTY_TARGET.test(raw)) return 'third_party';
  if (TASK_TARGET.test(raw)) return 'task';

  const hasYou = raw.includes('你');
  if (hasYou) return 'ai';
  if (SELF_TARGET.test(raw) || raw.includes('我')) return 'self';
  return 'general';
}

/**
 * 读取一句话的感知线索。所有数值有界；没有证据时给中性值，而不是给“平静”。
 * 返回：
 *   polarity           综合有效褒贬，-1..1（表面与意图不一致时以真实意图为准）
 *   surfacePolarity    词面表层褒贬，-1..1
 *   intentPolarity     真实意图褒贬，-1..1
 *   boundaryViolation  边界侵犯/情感勒索/人身攻击线索，0..1
 *   target             情绪/反馈指向（ai / self / third_party / task / general）
 *   intensity          语气强度，0..1
 *   certainty          说话确定度，0..1
 *   agency             归因指向（self / other / circumstance）及其权重
 *   norm               规范线索强度，0..1
 *   goal               目标线索强度，0..1
 *   dominanceHint      语气里的掌控/无力线索，0..1
 */
export function readCues(text) {
  const raw = String(text ?? '');
  let posScore = 0;
  let negScore = 0;
  let hits = 0;
  for (const [word, weight] of Object.entries(POSITIVE)) {
    if (raw.includes(word)) { posScore += weight; hits += 1; }
  }
  for (const [word, weight] of Object.entries(NEGATIVE)) {
    if (raw.includes(word)) { negScore += weight; hits += 1; }
  }

  const target = resolveTarget(raw);
  const guiltTrip = detectGuiltTrip(raw);
  const explicitAiHostility = AI_HOSTILITY.test(raw);

  let surfacePolarity = clamp(posScore + negScore, -1, 1);
  let intentPolarity = surfacePolarity;
  let boundaryViolation = 0;

  if (guiltTrip) {
    // 表面“为了你好”包装，实为贬低/控制越界
    surfacePolarity = round(clamp(Math.max(0.45, posScore + 0.45), 0.2, 1), 3);
    intentPolarity = round(clamp(Math.min(-0.7, negScore - 0.35), -1, -0.5), 3);
    boundaryViolation = 0.8;
    hits = Math.max(hits, 2);
  } else if (explicitAiHostility) {
    intentPolarity = round(clamp(Math.min(surfacePolarity, -0.7), -1, -0.4), 3);
    boundaryViolation = 0.75;
    hits = Math.max(hits, 2);
  }

  const polarity = guiltTrip ? intentPolarity : clamp(surfacePolarity, -1, 1);

  const intensifierCount = countHits(INTENSIFIERS, raw);
  const exclamations = (raw.match(/[!！]/g) ?? []).length;
  const repeated = (raw.match(/(.)\1{2,}/g) ?? []).length;
  const intensity = clamp(
    0.15 + 0.12 * intensifierCount + 0.18 * exclamations + 0.15 * repeated
      + 0.35 * Math.abs(polarity)
      + 0.2 * boundaryViolation,
  );

  const certainHigh = countHits(CERTAIN_HIGH, raw);
  const certainLow = countHits(CERTAIN_LOW, raw);
  const certainty = clamp(0.55 + 0.12 * certainHigh - 0.15 * certainLow, 0.05, 0.95);

  const self = countHits(AGENCY_SELF, raw);
  const other = countHits(AGENCY_OTHER, raw);
  const circumstance = countHits(AGENCY_CIRCUMSTANCE, raw);
  const agencyTotal = self + other + circumstance;
  const agency = {
    self: agencyTotal ? self / agencyTotal : 0,
    other: agencyTotal ? other / agencyTotal : 0,
    circumstance: agencyTotal ? circumstance / agencyTotal : 0,
    lead: agencyTotal
      ? (other >= self && other >= circumstance ? 'other'
        : self >= circumstance ? 'self' : 'circumstance')
      : 'unknown',
  };

  const norm = clamp(0.2 * countHits(NORM_MARKERS, raw) + (guiltTrip ? 0.5 : 0), 0, 1);
  const goal = clamp(0.25 * countHits(GOAL_MARKERS, raw), 0, 1);

  const lowCount = countHits(LOW_DOMINANCE, raw);
  const highCount = countHits(HIGH_DOMINANCE, raw);
  const dominanceHint = clamp(0.5 + 0.15 * highCount - 0.15 * lowCount, 0.1, 0.95);

  return {
    polarity: round(polarity, 3),
    surfacePolarity: round(surfacePolarity, 3),
    intentPolarity: round(intentPolarity, 3),
    boundaryViolation: round(boundaryViolation, 3),
    target,
    intensity: round(intensity, 3),
    certainty: round(certainty, 3),
    agency,
    norm: round(norm, 3),
    goal: round(goal, 3),
    dominanceHint: round(dominanceHint, 3),
    hits,
  };
}

export function detectType(text, cues = null) {
  const raw = String(text ?? '');
  const safeCues = cues ?? readCues(raw);
  if (APOLOGY.test(raw)) return 'repair';
  if (CONFLICT.test(raw)) {
    // 吐槽任务/Bug、第三方或自述疲惫不算与 AI 的人际冲突
    if (safeCues.target === 'ai' || (safeCues.target === 'general' && AI_HOSTILITY.test(raw))) {
      return 'conflict';
    }
  }
  if (PROMISE.test(raw)) return 'promise';
  if (HELP.test(raw)) return 'help';
  if (DISCLOSURE.test(raw)) return 'disclosure';
  return 'casual';
}

export function isAggressive(text, clues = null) {
  const raw = String(text ?? '');
  const safeCues = clues ?? readCues(raw);
  if (safeCues.target === 'task' || safeCues.target === 'third_party' || safeCues.target === 'self') {
    return false;
  }
  if (AI_HOSTILITY.test(raw)) return true;
  if (safeCues.target === 'ai' && AGGRESSION.test(raw)) return true;
  return false;
}

export function isApology(text) {
  return APOLOGY.test(String(text ?? ''));
}

export function hasAccountMarkers(text) {
  const raw = String(text ?? '');
  return ACCOUNT_MARKERS.some((w) => raw.includes(w));
}

export function accountQuality(text) {
  const raw = String(text ?? '');
  const markers = ACCOUNT_MARKERS.filter((w) => raw.includes(w)).length;
  const firstPerson = /(我|咱)/.test(raw);
  const lengthBonus = Math.min(0.25, raw.length / 120);
  return round(clamp(0.15 + 0.18 * markers + (firstPerson ? 0.1 : 0) + lengthBonus, 0, 1), 3);
}

export function salienceOf({ v, a, type, cfg, boundaryViolation = 0 }) {
  const boost = type === 'conflict' ? cfg.writePolicy.conflictBoost : 0;
  const disclosureBoost = type === 'disclosure' ? 0.1 : 0;
  const boundaryBoost = boundaryViolation >= 0.5 ? 0.15 : 0;
  return round(clamp(0.15 + 0.5 * Math.abs(v) + 0.3 * a + boost + disclosureBoost + boundaryBoost, 0, 1), 4);
}

export function observationsOf({ v, a, type, boundaryViolation = 0 }) {
  const obs = {};
  // warmth 只由正向亲近事件提供：冲突或边界侵犯绝不能推断为“温度”。
  if (v >= 0.15 && boundaryViolation < 0.5 && type !== 'conflict') {
    obs.warmth = round(clamp((v + 1) / 2), 4);
  }
  if (boundaryViolation >= 0.5) {
    obs.boundary = round(clamp(1 - boundaryViolation, 0, 1), 4);
  }
  if (type === 'conflict' || v <= -0.2) {
    obs.emotional_stability = round(clamp(1 - a), 4);
  }
  return obs;
}

export function isSubstantive(text) {
  const raw = String(text ?? '').trim();
  if (raw.length < 4) return false;
  if (FILLER.test(raw)) return false;
  return true;
}

export function summarize(text, max = 60) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  return raw.length <= max ? raw : `${raw.slice(0, max)}…`;
}

/**
 * 把「感知结果 + 评价结果推导出的情感量」组装成写入 TMA 的事件。
 * 事件里保留 VAD 只是记忆轨的量化，不参与任何“情绪识别”判断。
 * 注意：salience 始终由确定性公式计算，不接受模型直接指定。
 */
export function buildEvent({
  text,
  affect,
  cues,
  type,
  summary,
  obs,
  counterDims,
  uncertaintyNote,
  userId,
  ts,
  cfg,
  substantive,
} = {}) {
  if (substantive === false || !isSubstantive(text)) return null;
  const safeCues = cues ?? readCues(text);
  const safeType = type ?? detectType(text, safeCues);
  if (!affect) throw new Error('buildEvent 需要由评价层推导出的 affect');
  const boundaryViolation = safeCues.boundaryViolation ?? 0;
  const salience = salienceOf({ ...affect, type: safeType, cfg, boundaryViolation });

  return {
    userId,
    ts,
    type: safeType,
    summary: summary ?? summarize(text),
    valence: affect.v,
    arousal: affect.a,
    dominance: affect.d,
    salience,
    reliability: affect.confidence,
    repaired: safeType === 'repair',
    wasNegative: affect.v < 0,
    evidence: String(text).slice(0, 300),
    uncertaintyNote: uncertaintyNote
      ?? (safeType === 'conflict'
        ? '本次判断基于文本线索，可能把玩笑、反讽或短暂情绪误判为冲突。'
        : null),
    obs: obs ?? observationsOf({ ...affect, type: safeType, boundaryViolation }),
    counterDims: counterDims ?? [],
    cues: {
      polarity: safeCues.polarity,
      surfacePolarity: safeCues.surfacePolarity ?? safeCues.polarity,
      intentPolarity: safeCues.intentPolarity ?? safeCues.polarity,
      boundaryViolation,
      target: safeCues.target ?? 'general',
      intensity: safeCues.intensity,
      certainty: safeCues.certainty,
      norm: safeCues.norm,
      goal: safeCues.goal,
      agency: safeCues.agency.lead,
    },
  };
}
