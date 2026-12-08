import { daysBetween, iso, round } from '../core/util.js';
import { statusFor } from '../identity/self-model.js';

export function effectiveInterval(store, userId, cfg) {
  const recent = store.recentAuditStats(userId, 6);
  const skips = recent.filter((r) => r === 'skip').length;
  const rate = recent.length ? skips / recent.length : 0;
  return rate > cfg.calibration.fatigueSkipRate
    ? cfg.calibration.intervalDays * cfg.calibration.fatigueMultiplier
    : cfg.calibration.intervalDays;
}

export function auditDue(store, userId, now, cfg) {
  const user = store.getUser(userId);
  const interval = effectiveInterval(store, userId, cfg);
  if (!user?.last_audit_at) {
    return { due: true, interval, days: null };
  }
  const days = daysBetween(user.last_audit_at, now);
  return { due: days >= interval, interval, days: round(days, 2) };
}

function importance(imp) {
  return imp.weight * (1 - 0.5 * imp.confidence) + (imp.counter.length ? 0.1 : 0);
}

/**
 * 三日核对：只提 3 条，可一键跳过。
 * 目的不是收集偏好，而是打断“没说开的负面”单向累积。
 */
export function maybeCreateAudit(store, userId, now, cfg) {
  const due = auditDue(store, userId, now, cfg);
  if (!due.due) return { created: [], due };

  const candidates = store.listImpressions(userId)
    .filter((imp) => !imp.unstable)
    .sort((a, b) => importance(b) - importance(a))
    .slice(0, cfg.calibration.itemsPerAudit);

  if (!candidates.length) {
    return { created: [], due, reason: 'no_impressions' };
  }

  const created = candidates.map((imp) => {
    const auditId = store.createAudit({
      userId,
      impressionId: imp.id,
      dimension: imp.dimension,
      valueAtAudit: imp.value,
      confidenceAtAudit: imp.confidence,
      createdAt: now,
    });
    return {
      auditId,
      dimension: imp.dimension,
      value: imp.value,
      confidence: imp.confidence,
      evidenceCount: imp.evidence.length,
      counterCount: imp.counter.length,
    };
  });

  store.setLastAuditAt(userId, now);
  return { created, due };
}

export function applyAuditResult({ store, userId, auditId, result, value, note, now, cfg }) {
  const audit = store.getAudit(auditId);
  if (!audit) throw new Error(`audit ${auditId} not found`);

  const imp = store.getImpression(userId, audit.dimension);
  if (!imp) throw new Error(`impression ${audit.dimension} not found`);

  const updated = { ...imp, lastUpdated: now };

  if (result === 'confirm') {
    updated.confidence = Math.min(1, imp.confidence + cfg.calibration.confirmBonus);
    updated.auditDenied = false;
  } else if (result === 'deny') {
    updated.confidence = Math.max(0, imp.confidence * (1 - cfg.calibration.denyPenalty));
    updated.auditDenied = true;
  } else if (result === 'correct') {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      throw new Error('result=correct requires numeric --value');
    }
    updated.revisionHistory = [
      ...imp.revisionHistory,
      {
        at: iso(now),
        reason: 'audit_correct',
        prior: { value: imp.value, confidence: imp.confidence },
        note: note ?? null,
      },
    ];
    updated.value = value;
    updated.confidence = Math.max(0, imp.confidence * 0.9);
    updated.auditDenied = true;
  } else if (result === 'skip') {
    // 跳过不改动，只记录，用于核对疲劳统计
    updated.auditDenied = false;
  } else {
    throw new Error(`unknown audit result: ${result}`);
  }

  updated.status = statusFor(updated, cfg);
  store.saveImpression(updated);
  store.resolveAudit(auditId, { result, note: note ?? null, resolvedAt: now });

  return {
    auditId,
    result,
    dimension: audit.dimension,
    prior: { value: imp.value, confidence: imp.confidence },
    updated: { value: updated.value, confidence: updated.confidence, status: updated.status },
  };
}
