import { round } from '../../core/util.js';
import { intensity } from '../ledger/tma.js';

function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function bigrams(text) {
  const s = normalize(text);
  const out = new Set();
  if (s.length === 1) out.add(s);
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

export function similarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const gram of A) if (B.has(gram)) inter += 1;
  return inter / Math.sqrt(A.size * B.size);
}

function noiseOf(id) {
  return ((id * 9301 + 49297) % 233280) / 233280;
}

/**
 * 触发式检索 + 配额。记忆不常驻台面，只在用得着时出现。
 * trigger_score = α·similarity + β·unresolved_tension + ε·noise
 */
export function retrieve({ store, userId, query, turn, now, cfg, excludeEventId = null }) {
  const user = store.getUser(userId);
  const quota = cfg.retrieval.quotaTurns;
  const sinceLast = turn - Number(user.last_retrieval_turn ?? -999);
  if (sinceLast < quota) {
    return {
      triggered: false,
      reason: 'quota',
      remaining: quota - sinceLast,
      results: [],
    };
  }

  const events = store.listEvents(userId, { limit: 2000 });
  const scored = events
    .filter((e) => e.id !== excludeEventId)
    .map((event) => {
      const sim = similarity(query, event.summary);
      const tension = event.type === 'conflict' && !event.repaired ? 1 : 0;
      const trigger = cfg.retrieval.alpha * sim
        + cfg.retrieval.beta * tension
        + cfg.retrieval.epsilon * noiseOf(event.id);
      const strength = intensity(event, now, cfg);
      const priority = trigger * (0.5 + 0.5 * strength);
      return {
        eventId: event.id,
        ts: event.ts,
        type: event.type,
        summary: event.summary,
        repaired: event.repaired,
        similarity: round(sim, 4),
        tension,
        trigger: round(trigger, 4),
        strength: round(strength, 4),
        priority: round(priority, 4),
      };
    })
    .filter((c) => c.similarity > 0 || c.tension > 0)
    .sort((a, b) => b.priority - a.priority);

  const best = scored[0];
  if (!best || best.trigger < cfg.retrieval.threshold) {
    return {
      triggered: false,
      reason: 'below_threshold',
      best: best ?? null,
      results: [],
    };
  }

  const results = scored.slice(0, cfg.retrieval.topK);
  store.setLastRetrievalTurn(userId, turn);
  return { triggered: true, reason: 'triggered', results };
}
