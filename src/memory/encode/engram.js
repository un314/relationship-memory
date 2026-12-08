import { clamp, round } from '../../core/util.js';

const DAY_MS = 86_400_000;

/**
 * 联想记忆层（engram）：把记忆编码成稀疏分布表示，用"线索 → 激活扩散"来想起，
 * 而不是用 SQL 查询。当前是骨架版：位向量存在内存里，首次使用时从事件表重建。
 *
 * 容量说明：2048 维、每条约 48 位，现有规模适合几百到上千条记忆做机制验证；
 * 再往上需要扩维或加哈希索引层。
 */

function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * 文本 → 稀疏位向量。用最小哈希选取：取哈希值最小的 active 个位置，
 * 这样长短文本共享片段时仍有稳定重叠。
 */
export function sparseCode(text, { dim = 2048, active = 48 } = {}) {
  const s = normalize(text);
  const grams = s.length <= 1
    ? [s || '∅']
    : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));

  const positionHash = new Map();
  for (const gram of grams) {
    const h = hash32(gram);
    const pos = h % dim;
    const previous = positionHash.get(pos);
    if (previous === undefined || h < previous) positionHash.set(pos, h);
  }

  return Int32Array.from(
    [...positionHash.entries()]
      .sort((left, right) => left[1] - right[1])
      .slice(0, active)
      .map(([pos]) => pos)
      .sort((left, right) => left - right),
  );
}

function overlapCount(left, right) {
  let i = 0;
  let j = 0;
  let shared = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      shared += 1;
      i += 1;
      j += 1;
    } else if (left[i] < right[j]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return shared;
}

export class EngramIndex {
  constructor({ dim = 2048, active = 48 } = {}) {
    this.dim = dim;
    this.active = active;
    this.byId = new Map();
    this.postings = Array.from({ length: dim }, () => []);
  }

  add(event) {
    if (!event?.id) return null;
    if (this.byId.has(event.id)) return this.byId.get(event.id);

    const bits = sparseCode(event.summary ?? '', { dim: this.dim, active: this.active });
    if (!bits.length) return null;

    const engram = {
      eventId: event.id,
      bits,
      summary: event.summary ?? '',
      type: event.type ?? 'casual',
      valence: event.valence ?? 0,
      salience: event.salience ?? 0,
      ts: new Date(event.ts).getTime(),
      strength: event.strength ?? 1,
    };
    this.byId.set(event.id, engram);
    for (const bit of bits) this.postings[bit].push(engram);
    return engram;
  }

  /** 从事件表重建：用于冷启动或进程重启后恢复"记忆底子"。 */
  loadFromEvents(events) {
    for (const event of events) this.add(event);
    return this;
  }

  /**
   * 线索 → 激活 → 扩散 → 浮出。
   * 情绪一致性：当下效价为负时，负性记忆更容易浮上来。
   */
  recall(cue, {
    now = Date.now(),
    affect = null,
    limit = 5,
    excludeEventId = null,
    minSimilarity = 0.15,
  } = {}) {
    const cueBits = sparseCode(cue, { dim: this.dim, active: this.active });
    if (!cueBits.length) return { results: [], top: null, cueBits: 0 };

    const shared = new Map();
    for (const bit of cueBits) {
      for (const engram of this.postings[bit]) {
        shared.set(engram.eventId, (shared.get(engram.eventId) ?? 0) + 1);
      }
    }

    const scored = [];
    for (const [eventId, count] of shared) {
      if (eventId === excludeEventId) continue;
      const engram = this.byId.get(eventId);
      const similarity = count / Math.sqrt(cueBits.length * engram.bits.length);
      if (similarity < minSimilarity) continue;

      const ageDays = Math.max(0, (now - engram.ts) / DAY_MS);
      const recency = 0.25 + 0.75 * Math.exp(-ageDays / 240);
      const importance = 0.4 + 0.6 * clamp(engram.salience, 0, 1);
      const mood = affect
        ? 1 + 0.5 * affect.v * Math.sign(engram.valence || 0) * Math.min(1, Math.abs(affect.v))
        : 1;
      const score = similarity * recency * importance * mood * (engram.strength ?? 1);

      scored.push({ engram, similarity, score, ageDays, via: 'direct' });
    }

    scored.sort((left, right) => right.score - left.score
      || right.similarity - left.similarity
      || left.engram.eventId - right.engram.eventId);

    // 激活扩散：与最强记忆共享较多位向量的条目，被顺带点亮（联想）
    const top = scored[0];
    if (top) {
      const topBits = new Set(top.engram.bits);
      for (const candidate of scored.slice(1)) {
        let coactive = 0;
        for (const bit of candidate.engram.bits) if (topBits.has(bit)) coactive += 1;
        if (coactive >= 3) {
          candidate.score += 0.15 * (coactive / top.engram.bits.length);
          candidate.via = 'assoc';
        }
      }
      scored.sort((left, right) => right.score - left.score
        || right.similarity - left.similarity
        || left.engram.eventId - right.engram.eventId);
    }

    const results = scored.slice(0, limit).map((item) => ({
      eventId: item.engram.eventId,
      summary: item.engram.summary,
      type: item.engram.type,
      valence: item.engram.valence,
      ts: new Date(item.engram.ts).toISOString(),
      ageDays: round(item.ageDays, 0),
      similarity: round(item.similarity, 3),
      score: round(item.score, 3),
      via: item.via,
    }));

    return { results, top: results[0] ?? null, cueBits: cueBits.length };
  }
}
