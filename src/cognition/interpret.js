import { pmSummary } from '../identity/self-model.js';
import { asmSummary } from '../affect/state.js';
import { relationSummary } from '../relation/account.js';
import { interoceptionText } from '../neuron/readout.js';
import { readStance } from '../social/stance.js';
import { tokenEstimate, truncateToTokens } from '../core/util.js';

/**
 * 认知层（cognition）：把「评价 + 情感 + 画像 + 关系 + 记忆 + 体内状态」
 * 合成当下情境理解，并压缩成可注入的常量卡。
 *
 * 它回答：此刻最该被注意到的是什么？哪些往事被想起来了？该以什么姿态进入对话？
 * 它禁止：把评价写成人格结论；无证据地虚构“我记得”；声称主观体验。
 */

function appraisalText(appraisal) {
  if (!appraisal) return '';
  const agencyMap = { self: '自己', other: '对方', circumstance: '外部处境', unknown: '未定' };
  const agency = agencyMap[appraisal.agency] ?? '未定';
  return `【评价】相关性 ${appraisal.relevance.toFixed(2)}｜目标一致 ${appraisal.congruence.toFixed(2)}`
    + `｜归因 ${agency}｜确定 ${appraisal.certainty.toFixed(2)}｜应对 ${appraisal.coping.toFixed(2)}`;
}

export function buildInjection({
  asm,
  impressions,
  relation,
  cfg,
  interoception = null,
  association = null,
  appraisal = null,
  repair = null,
  elapsedDays = 0,
}) {
  const pm = pmSummary(impressions, cfg);
  const asmText = asmSummary(asm);
  const rmText = relationSummary(relation);
  const interoText = interoceptionText(interoception);
  const stance = readStance({ relation, repair });
  const assocTop = association?.top;
  const assocText = assocTop && assocTop.similarity >= 0.2
    ? `【联想】想起：${assocTop.summary}（${assocTop.ageDays} 天前，激活 ${assocTop.similarity}）`
    : '';
  const apprText = appraisalText(appraisal);
  const days = Number(elapsedDays ?? 0);
  const timeGapText = Number.isFinite(days) && days >= 1
    ? `【时间间隔】距上次互动 ${Math.round(days)} 天`
    : '';

  const userAffectInferred = asmText;
  const agentInternalState = [stance.text, interoText].filter(Boolean).join('｜');

  const raw = [
    '【常量注入卡】',
    timeGapText,
    `【情感状态（用户推断）】${userAffectInferred}`,
    interoText,
    apprText,
    `【关系立场（系统内部）】${stance.text}`,
    `【用户画像】${pm.text}`,
    `【关系】${rmText}`,
    assocText,
  ].filter(Boolean).join('\n');
  const text = truncateToTokens(raw, cfg.context.tokenBudget, cfg.context.charsPerToken);
  return {
    text,
    tokens: tokenEstimate(text, cfg.context.charsPerToken),
    budget: cfg.context.tokenBudget,
    elapsedDays: Number.isFinite(days) ? days : 0,
    parts: {
      asm: asmText,
      userAffectInferred,
      agentInternalState,
      timeGap: timeGapText,
      pm: pm.text,
      rm: rmText,
      interoception: interoText,
      appraisal: apprText,
      stance: stance.text,
      association: assocText,
    },
  };
}
