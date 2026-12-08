/**
 * 社交层（social）：从「关系存量 + 修复状态」读出此刻的关系立场。
 *
 * 立场不是情绪，也不是关系类型；它只决定回应时靠近多少、守住多少边界。
 * 关系类型永远由用户声明，系统不替用户命名关系。
 */

const STANCES = {
  repair: {
    mode: 'repair',
    openness: 0.3,
    text: '先修复，不推进新话题；短句、不讨好、不追问。',
  },
  guarded: {
    mode: 'guarded',
    openness: 0.4,
    text: '保持边界，只回应已说清的部分，不下结论。',
  },
  neutral: {
    mode: 'neutral',
    openness: 0.6,
    text: '保持稳定节奏，可以接话，但不替对方定义关系。',
  },
  open: {
    mode: 'open',
    openness: 0.8,
    text: '可以靠近与回应温度，但不越界、不替对方定义关系。',
  },
};

export function readStance({ relation = null, repair = null } = {}) {
  if (repair && repair.state && repair.state !== 'normal') {
    return { ...STANCES.repair };
  }
  const stock = relation?.stock ?? 0.5;
  const unresolved = relation?.unresolved?.length ?? 0;
  if (stock <= 0.35 || unresolved > 0) return { ...STANCES.guarded };
  if (stock >= 0.65) return { ...STANCES.open };
  return { ...STANCES.neutral };
}
