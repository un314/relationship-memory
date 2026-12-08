import { clamp, daysBetween, iso, jparse, jstr, round } from '../../core/util.js';

export const WORK_MEMORY_KINDS = Object.freeze([
  'decision',
  'fact',
  'pitfall',
  'preference',
  'file_map',
  'nav_index',
]);

export const WORK_MEMORY_STATUSES = Object.freeze([
  'active',
  'superseded',
  'archived',
]);

const KIND_SET = new Set(WORK_MEMORY_KINDS);
const STATUS_SET = new Set(WORK_MEMORY_STATUSES);

function rowToWorkMemory(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    agentId: row.agent_id,
    userId: row.user_id,
    project: row.project,
    kind: row.kind,
    title: row.title,
    content: row.content,
    tags: jparse(row.tags, []),
    status: row.status,
    supersededBy: row.superseded_by == null ? null : Number(row.superseded_by),
    importance: Number(row.importance),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const clean = String(tag ?? '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function escapeFtsTerm(term) {
  return `"${String(term).replace(/"/g, '""')}"`;
}

function escapeLike(term) {
  return String(term).replace(/[\\%_]/g, '\\$&');
}

function buildScopeFilter({ agentId, userId, project, kind, includeSuperseded, status }, alias = '') {
  const col = (name) => (alias ? `${alias}.${name}` : name);
  const clauses = [`${col('agent_id')} = ?`, `${col('user_id')} = ?`];
  const params = [agentId || 'default', userId || 'default'];

  if (project) {
    clauses.push(`${col('project')} = ?`);
    params.push(project);
  }
  if (kind) {
    if (!KIND_SET.has(kind)) {
      throw new Error(`Invalid work memory kind "${kind}". Expected one of: ${WORK_MEMORY_KINDS.join(', ')}`);
    }
    clauses.push(`${col('kind')} = ?`);
    params.push(kind);
  }
  if (!includeSuperseded) {
    const targetStatus = status ?? 'active';
    if (targetStatus !== 'all') {
      clauses.push(`${col('status')} = ?`);
      params.push(targetStatus);
    }
  }

  return { where: clauses.join(' AND '), params };
}

function scoreCandidate(mem, terms, matchedByFts, now) {
  const titleLower = mem.title.toLowerCase();
  const contentLower = mem.content.toLowerCase();
  const tagsLower = mem.tags.join(' ').toLowerCase();
  const haystack = `${titleLower}\n${contentLower}\n${tagsLower}`;

  let textScore = 0;
  if (terms.length) {
    let hitCount = 0;
    let titleHit = false;
    for (const term of terms) {
      const lower = term.toLowerCase();
      if (haystack.includes(lower)) hitCount += 1;
      if (titleLower.includes(lower)) titleHit = true;
    }
    const coverage = hitCount / terms.length;
    textScore = clamp(coverage * 0.75 + (titleHit ? 0.2 : 0) + (matchedByFts ? 0.1 : 0), 0, 1);
  } else {
    textScore = 0.5;
  }

  const ageDays = Math.max(0, daysBetween(mem.updatedAt, now));
  const recencyScore = 1 / (1 + ageDays / 30);
  const importanceScore = clamp(mem.importance, 0, 1);

  let combined = 0.55 * textScore + 0.30 * importanceScore + 0.15 * recencyScore;
  if (mem.status === 'superseded') combined *= 0.85;
  if (mem.status === 'archived') combined *= 0.75;
  return round(combined, 4);
}

export function saveWorkMemory(store, input) {
  if (!store?.db) throw new Error('saveWorkMemory requires a Store');
  const agentId = String(input?.agentId ?? 'default').trim() || 'default';
  const userId = String(input?.userId ?? 'default').trim() || 'default';
  const project = String(input?.project ?? 'global').trim() || 'global';
  const kind = String(input?.kind ?? '').trim();
  const title = String(input?.title ?? '').trim();
  const content = String(input?.content ?? '').trim();
  const status = String(input?.status ?? 'active').trim();

  if (!KIND_SET.has(kind)) {
    throw new Error(`Invalid work memory kind "${kind}". Expected one of: ${WORK_MEMORY_KINDS.join(', ')}`);
  }
  if (!STATUS_SET.has(status)) {
    throw new Error(`Invalid work memory status "${status}". Expected one of: ${WORK_MEMORY_STATUSES.join(', ')}`);
  }
  if (!title) throw new Error('saveWorkMemory requires a non-empty title');
  if (!content) throw new Error('saveWorkMemory requires a non-empty content');

  const rawImportance = input?.importance === undefined || input?.importance === null
    ? 0.5
    : Number(input.importance);
  if (Number.isNaN(rawImportance)) {
    throw new Error('saveWorkMemory importance must be a valid number');
  }
  const importance = clamp(rawImportance, 0, 1);
  const tags = normalizeTags(input?.tags);
  const supersedesId = input?.supersedesId == null ? null : Number(input.supersedesId);
  const nowTs = iso(input?.now ?? new Date());

  const { db } = store;
  const insertStmt = db.prepare(`
    INSERT INTO work_memories(
      agent_id, user_id, project, kind, title, content, tags,
      status, superseded_by, importance, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
  `);

  let newId;
  if (supersedesId != null) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const oldRow = db.prepare('SELECT id FROM work_memories WHERE id = ?').get(supersedesId);
      if (!oldRow) {
        throw new Error(`Cannot supersede non-existent work memory #${supersedesId}`);
      }
      const res = insertStmt.run(
        agentId, userId, project, kind, title, content, jstr(tags),
        status, importance, nowTs, nowTs,
      );
      newId = Number(res.lastInsertRowid);
      db.prepare(`
        UPDATE work_memories
        SET status = 'superseded', superseded_by = ?, updated_at = ?
        WHERE id = ?
      `).run(newId, nowTs, supersedesId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } else {
    const res = insertStmt.run(
      agentId, userId, project, kind, title, content, jstr(tags),
      status, importance, nowTs, nowTs,
    );
    newId = Number(res.lastInsertRowid);
  }

  return rowToWorkMemory(db.prepare('SELECT * FROM work_memories WHERE id = ?').get(newId));
}

export function listWorkMemories(store, opts = {}) {
  if (!store?.db) throw new Error('listWorkMemories requires a Store');
  const limit = Math.max(1, Number(opts.limit ?? 50));
  const { where, params } = buildScopeFilter({
    agentId: opts.agentId ?? 'default',
    userId: opts.userId ?? 'default',
    project: opts.project ?? null,
    kind: opts.kind ?? null,
    includeSuperseded: Boolean(opts.includeSuperseded),
    status: opts.status ?? 'active',
  });

  const rows = store.db.prepare(`
    SELECT * FROM work_memories
    WHERE ${where}
    ORDER BY importance DESC, updated_at DESC, id DESC
    LIMIT ?
  `).all(...params, limit);

  return rows.map(rowToWorkMemory);
}

export function searchWorkMemories(store, opts = {}) {
  if (!store?.db) throw new Error('searchWorkMemories requires a Store');
  const limit = Math.max(1, Number(opts.limit ?? 5));
  const now = opts.now ?? new Date();
  const rawQuery = String(opts.query ?? '').trim();

  if (!rawQuery) {
    return listWorkMemories(store, {
      agentId: opts.agentId ?? 'default',
      userId: opts.userId ?? 'default',
      project: opts.project ?? null,
      kind: opts.kind ?? null,
      includeSuperseded: Boolean(opts.includeSuperseded),
      limit,
    }).map((mem) => ({
      ...mem,
      score: scoreCandidate(mem, [], false, now),
    }));
  }

  const terms = rawQuery.split(/\s+/).filter(Boolean);
  const ftsTerms = terms.filter((t) => [...t].length >= 3);
  const shortTerms = terms.filter((t) => [...t].length < 3);

  const candidates = new Map();
  const ftsHits = new Set();
  const candidateCap = Math.max(limit * 6, 30);

  // 1) FTS5 trigram search for 3+ character terms
  if (ftsTerms.length > 0) {
    const { where, params } = buildScopeFilter({
      agentId: opts.agentId ?? 'default',
      userId: opts.userId ?? 'default',
      project: opts.project ?? null,
      kind: opts.kind ?? null,
      includeSuperseded: Boolean(opts.includeSuperseded),
      status: 'active',
    }, 'w');
    const matchExpr = ftsTerms.map(escapeFtsTerm).join(' OR ');
    try {
      const rows = store.db.prepare(`
        SELECT w.*
        FROM work_memories_fts f
        JOIN work_memories w ON w.id = f.rowid
        WHERE work_memories_fts MATCH ? AND ${where}
        ORDER BY bm25(work_memories_fts) ASC, w.importance DESC, w.updated_at DESC
        LIMIT ?
      `).all(matchExpr, ...params, candidateCap);

      for (const row of rows) {
        const mem = rowToWorkMemory(row);
        candidates.set(mem.id, mem);
        ftsHits.add(mem.id);
      }
    } catch {
      // Fall through to LIKE fallback if FTS5 rejects an unusual token sequence
    }
  }

  // 2) LIKE fallback for short (1-2 char) terms (e.g. Chinese "报销", "交接") or insufficient FTS hits
  const likeTerms = shortTerms.length > 0
    ? shortTerms
    : (candidates.size < limit ? terms : []);

  if (likeTerms.length > 0) {
    const { where, params } = buildScopeFilter({
      agentId: opts.agentId ?? 'default',
      userId: opts.userId ?? 'default',
      project: opts.project ?? null,
      kind: opts.kind ?? null,
      includeSuperseded: Boolean(opts.includeSuperseded),
      status: 'active',
    });

    const likeClauses = [];
    const likeParams = [];
    for (const term of likeTerms) {
      const pattern = `%${escapeLike(term)}%`;
      likeClauses.push("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')");
      likeParams.push(pattern, pattern, pattern);
    }

    const rows = store.db.prepare(`
      SELECT * FROM work_memories
      WHERE ${where} AND (${likeClauses.join(' OR ')})
      ORDER BY importance DESC, updated_at DESC, id DESC
      LIMIT ?
    `).all(...params, ...likeParams, candidateCap);

    for (const row of rows) {
      const mem = rowToWorkMemory(row);
      if (!candidates.has(mem.id)) {
        candidates.set(mem.id, mem);
      }
    }
  }

  const scored = [...candidates.values()].map((mem) => ({
    ...mem,
    score: scoreCandidate(mem, terms, ftsHits.has(mem.id), now),
  }));

  scored.sort((a, b) => (
    (b.score - a.score)
    || (b.importance - a.importance)
    || b.updatedAt.localeCompare(a.updatedAt)
    || (b.id - a.id)
  ));

  return scored.slice(0, limit);
}
