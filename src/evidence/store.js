import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { iso, jparse, jstr, resolveScopeUserId } from '../core/util.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  user_id            TEXT PRIMARY KEY,
  created_at         TEXT NOT NULL,
  turns              INTEGER NOT NULL DEFAULT 0,
  last_retrieval_turn INTEGER NOT NULL DEFAULT -999,
  last_audit_at      TEXT
);

CREATE TABLE IF NOT EXISTS turns (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  session_id TEXT,
  ts         TEXT NOT NULL,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          TEXT NOT NULL,
  ts               TEXT NOT NULL,
  type             TEXT NOT NULL,
  summary          TEXT NOT NULL,
  valence          REAL NOT NULL,
  arousal          REAL NOT NULL,
  dominance        REAL NOT NULL,
  salience         REAL NOT NULL,
  reliability      REAL NOT NULL,
  repaired         INTEGER NOT NULL DEFAULT 0,
  was_negative     INTEGER NOT NULL DEFAULT 0,
  archived         INTEGER NOT NULL DEFAULT 0,
  evidence         TEXT,
  uncertainty_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_user_ts ON events(user_id, ts);

CREATE TABLE IF NOT EXISTS event_obs (
  event_id   INTEGER NOT NULL,
  user_id    TEXT NOT NULL,
  dimension  TEXT NOT NULL,
  value      REAL NOT NULL,
  is_counter INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, dimension)
);
CREATE INDEX IF NOT EXISTS idx_obs_user_dim ON event_obs(user_id, dimension);

CREATE TABLE IF NOT EXISTS impressions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          TEXT NOT NULL,
  dimension        TEXT NOT NULL,
  value            REAL NOT NULL,
  confidence       REAL NOT NULL,
  weight           REAL NOT NULL,
  evidence         TEXT,
  counter          TEXT,
  status           TEXT NOT NULL DEFAULT 'pending',
  unstable         INTEGER NOT NULL DEFAULT 0,
  audit_denied     INTEGER NOT NULL DEFAULT 0,
  low_a_streak     INTEGER NOT NULL DEFAULT 0,
  last_updated     TEXT NOT NULL,
  last_rewrite     TEXT NOT NULL,
  revision_history TEXT,
  UNIQUE(user_id, dimension)
);

CREATE TABLE IF NOT EXISTS asm_state (
  user_id    TEXT PRIMARY KEY,
  v          REAL NOT NULL,
  a          REAL NOT NULL,
  d          REAL NOT NULL,
  confidence REAL NOT NULL,
  updated_at TEXT NOT NULL,
  baseline   TEXT,
  n          INTEGER NOT NULL DEFAULT 0,
  last_z     TEXT
);

CREATE TABLE IF NOT EXISTS relation (
  user_id        TEXT PRIMARY KEY,
  declared_type  TEXT NOT NULL DEFAULT '未定义',
  declared_at    TEXT NOT NULL,
  stock          REAL NOT NULL,
  trend          REAL NOT NULL,
  unresolved     TEXT,
  last_repair    TEXT,
  open_debts     TEXT,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repair_state (
  user_id  TEXT PRIMARY KEY,
  state    TEXT NOT NULL DEFAULT 'normal',
  since    TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audits (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id               TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  impression_id         INTEGER NOT NULL,
  dimension             TEXT NOT NULL,
  value_at_audit        REAL NOT NULL,
  confidence_at_audit   REAL NOT NULL,
  result                TEXT,
  note                  TEXT,
  resolved_at           TEXT
);

CREATE TABLE IF NOT EXISTS episodes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL,
  run_id         INTEGER,
  t0             TEXT NOT NULL,
  t1             TEXT NOT NULL,
  event_ids      TEXT NOT NULL,
  dominant_type  TEXT NOT NULL,
  mean_v         REAL NOT NULL,
  mean_a         REAL NOT NULL,
  peak_salience  REAL NOT NULL,
  importance     REAL NOT NULL,
  summary        TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_episodes_user_t ON episodes(user_id, t1);

CREATE TABLE IF NOT EXISTS consolidation_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT NOT NULL,
  ran_at       TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  debt         REAL NOT NULL,
  events_in    INTEGER NOT NULL,
  episodes_out INTEGER NOT NULL,
  replayed     INTEGER NOT NULL,
  report       TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_user_at ON consolidation_runs(user_id, ran_at);

CREATE TABLE IF NOT EXISTS engram_strength (
  user_id     TEXT NOT NULL,
  event_id    INTEGER NOT NULL,
  strength    REAL NOT NULL,
  last_active TEXT,
  PRIMARY KEY (user_id, event_id)
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id        TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT 'assistant',
  persona_summary TEXT NOT NULL DEFAULT '',
  style_traits    TEXT NOT NULL DEFAULT '[]',
  boundaries      TEXT NOT NULL DEFAULT '[]',
  shared_memes    TEXT NOT NULL DEFAULT '[]',
  growth_notes    TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS work_memories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id      TEXT NOT NULL DEFAULT 'default',
  user_id       TEXT NOT NULL DEFAULT 'default',
  project       TEXT NOT NULL DEFAULT 'global',
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  content       TEXT NOT NULL,
  tags          TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'active',
  superseded_by INTEGER,
  importance    REAL NOT NULL DEFAULT 0.5,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_memories_scope
  ON work_memories(agent_id, user_id, project, status);

CREATE VIRTUAL TABLE IF NOT EXISTS work_memories_fts USING fts5(
  title,
  content,
  tags,
  content='work_memories',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS work_memories_ai AFTER INSERT ON work_memories BEGIN
  INSERT INTO work_memories_fts(rowid, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS work_memories_ad AFTER DELETE ON work_memories BEGIN
  INSERT INTO work_memories_fts(work_memories_fts, rowid, title, content, tags)
  VALUES ('delete', old.id, old.title, old.content, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS work_memories_au AFTER UPDATE ON work_memories BEGIN
  INSERT INTO work_memories_fts(work_memories_fts, rowid, title, content, tags)
  VALUES ('delete', old.id, old.title, old.content, old.tags);
  INSERT INTO work_memories_fts(rowid, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags);
END;

CREATE TABLE IF NOT EXISTS handoffs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id      TEXT NOT NULL DEFAULT 'default',
  user_id       TEXT NOT NULL DEFAULT 'default',
  project       TEXT NOT NULL DEFAULT 'global',
  goal          TEXT NOT NULL,
  completed     TEXT NOT NULL DEFAULT '[]',
  decisions     TEXT NOT NULL DEFAULT '[]',
  touched_files TEXT NOT NULL DEFAULT '[]',
  open_issues   TEXT NOT NULL DEFAULT '[]',
  next_step     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_handoffs_scope
  ON handoffs(agent_id, user_id, project, status, id);

CREATE TABLE IF NOT EXISTS neuron_state (
  user_id    TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_traits (
  agent_id     TEXT NOT NULL,
  trait        TEXT NOT NULL,
  value        REAL NOT NULL,
  confidence   REAL NOT NULL,
  weight       REAL NOT NULL,
  evidence     TEXT NOT NULL DEFAULT '[]',
  counter      TEXT NOT NULL DEFAULT '[]',
  last_updated TEXT NOT NULL,
  PRIMARY KEY (agent_id, trait)
);
`;

function rowToEvent(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: row.user_id,
    ts: row.ts,
    type: row.type,
    summary: row.summary,
    valence: row.valence,
    arousal: row.arousal,
    dominance: row.dominance,
    salience: row.salience,
    reliability: row.reliability,
    repaired: Boolean(row.repaired),
    wasNegative: Boolean(row.was_negative),
    archived: Boolean(row.archived),
    evidence: row.evidence,
    uncertaintyNote: row.uncertainty_note,
  };
}

function rowToImpression(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: row.user_id,
    dimension: row.dimension,
    value: row.value,
    confidence: row.confidence,
    weight: row.weight,
    evidence: jparse(row.evidence, []),
    counter: jparse(row.counter, []),
    status: row.status,
    unstable: Boolean(row.unstable),
    auditDenied: Boolean(row.audit_denied),
    lowAStreak: Number(row.low_a_streak ?? 0),
    lastUpdated: row.last_updated,
    lastRewrite: row.last_rewrite,
    revisionHistory: jparse(row.revision_history, []),
  };
}

function rowToAgent(row) {
  if (!row) return null;
  return {
    agentId: row.agent_id,
    name: row.name,
    role: row.role,
    personaSummary: row.persona_summary,
    styleTraits: jparse(row.style_traits, []),
    boundaries: jparse(row.boundaries, []),
    sharedMemes: jparse(row.shared_memes, []),
    growthNotes: jparse(row.growth_notes, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToAgentTrait(row) {
  if (!row) return null;
  return {
    agentId: row.agent_id,
    trait: row.trait,
    value: row.value,
    confidence: row.confidence,
    weight: row.weight,
    evidence: jparse(row.evidence, []),
    counter: jparse(row.counter, []),
    lastUpdated: row.last_updated,
  };
}

export class Store {
  constructor(dbPath) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    } else {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  // ---------- users / turns ----------

  ensureUser(userId, now = new Date()) {
    const ts = iso(now);
    this.db.prepare(
      'INSERT OR IGNORE INTO users(user_id, created_at, last_audit_at) VALUES (?, ?, ?)'
    ).run(userId, ts, ts);
    return this.getUser(userId);
  }

  getUser(userId) {
    const row = this.db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
    return row ? { ...row } : null;
  }

  addTurn({ userId, sessionId = 'default', ts, role, text }) {
    this.db.prepare(
      'INSERT INTO turns(user_id, session_id, ts, role, text) VALUES (?, ?, ?, ?, ?)'
    ).run(userId, sessionId, iso(ts), role, text);
  }

  bumpTurns(userId) {
    this.db.prepare('UPDATE users SET turns = turns + 1 WHERE user_id = ?').run(userId);
    return Number(this.getUser(userId).turns);
  }

  setLastRetrievalTurn(userId, turn) {
    this.db.prepare('UPDATE users SET last_retrieval_turn = ? WHERE user_id = ?')
      .run(turn, userId);
  }

  setLastAuditAt(userId, ts) {
    this.db.prepare('UPDATE users SET last_audit_at = ? WHERE user_id = ?')
      .run(iso(ts), userId);
  }

  listTurns(userId, limit = 50) {
    return this.db.prepare(
      'SELECT * FROM turns WHERE user_id = ? ORDER BY id DESC LIMIT ?'
    ).all(userId, limit).map((r) => ({ ...r }));
  }

  // ---------- events ----------

  addEvent(event) {
    const result = this.db.prepare(`
      INSERT INTO events(
        user_id, ts, type, summary, valence, arousal, dominance, salience,
        reliability, repaired, was_negative, archived, evidence, uncertainty_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.userId,
      iso(event.ts),
      event.type,
      event.summary,
      event.valence,
      event.arousal,
      event.dominance ?? 0.5,
      event.salience,
      event.reliability,
      event.repaired ? 1 : 0,
      event.wasNegative ? 1 : 0,
      event.archived ? 1 : 0,
      event.evidence ?? null,
      event.uncertaintyNote ?? null,
    );
    const eventId = Number(result.lastInsertRowid);

    const obs = event.obs ?? {};
    const counterDims = new Set(event.counterDims ?? []);
    const stmt = this.db.prepare(
      'INSERT OR REPLACE INTO event_obs(event_id, user_id, dimension, value, is_counter) VALUES (?, ?, ?, ?, ?)'
    );
    for (const [dimension, value] of Object.entries(obs)) {
      stmt.run(eventId, event.userId, dimension, value, counterDims.has(dimension) ? 1 : 0);
    }
    return { ...event, id: eventId };
  }

  getEvent(eventId) {
    return rowToEvent(this.db.prepare('SELECT * FROM events WHERE id = ?').get(eventId));
  }

  listEvents(userId, { limit = 2000, includeArchived = true } = {}) {
    const clause = includeArchived ? '' : 'AND archived = 0';
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE user_id = ? ${clause} ORDER BY ts ASC LIMIT ?`
    ).all(userId, limit);
    return rows.map(rowToEvent);
  }

  listObservations(userId, dimension) {
    const rows = this.db.prepare(`
      SELECT e.id AS event_id, e.ts, e.type, e.valence, e.arousal, e.salience,
             e.reliability, e.archived, o.value AS x, o.is_counter
      FROM event_obs o
      JOIN events e ON e.id = o.event_id
      WHERE o.user_id = ? AND o.dimension = ?
      ORDER BY e.ts ASC
    `).all(userId, dimension);

    return rows.map((row) => ({
      eventId: Number(row.event_id),
      x: row.x,
      isCounter: Boolean(row.is_counter),
      event: {
        id: Number(row.event_id),
        ts: row.ts,
        type: row.type,
        valence: row.valence,
        arousal: row.arousal,
        salience: row.salience,
        reliability: row.reliability,
        archived: Boolean(row.archived),
      },
    }));
  }

  neutralizeNegative(userId, { since, until, types = null }) {
    const rows = this.db.prepare(`
      SELECT id FROM events
      WHERE user_id = ? AND valence < 0 AND repaired = 0 AND ts >= ? AND ts <= ?
    `).all(userId, iso(since), iso(until));
    const allowed = types ? new Set(types) : null;
    const selected = rows
      .map((row) => this.getEvent(Number(row.id)))
      .filter((event) => event && (!allowed || allowed.has(event.type)));

    const stmt = this.db.prepare(`
      UPDATE events SET repaired = 1, was_negative = 1, valence = 0, arousal = 0
      WHERE id = ?
    `);
    for (const event of selected) stmt.run(event.id);
    return selected.map((event) => event.id);
  }

  markEventRepaired(eventId) {
    this.db.prepare('UPDATE events SET repaired = 1 WHERE id = ?').run(eventId);
  }

  markArchived(eventIds) {
    if (!eventIds.length) return 0;
    const stmt = this.db.prepare('UPDATE events SET archived = 1 WHERE id = ?');
    for (const id of eventIds) stmt.run(id);
    return eventIds.length;
  }

  // ---------- impressions ----------

  getImpression(userId, dimension) {
    return rowToImpression(this.db.prepare(
      'SELECT * FROM impressions WHERE user_id = ? AND dimension = ?'
    ).get(userId, dimension));
  }

  listImpressions(userId) {
    return this.db.prepare(
      'SELECT * FROM impressions WHERE user_id = ? ORDER BY dimension ASC'
    ).all(userId).map(rowToImpression);
  }

  saveImpression(imp) {
    this.db.prepare(`
      INSERT INTO impressions(
        user_id, dimension, value, confidence, weight, evidence, counter, status,
        unstable, audit_denied, low_a_streak, last_updated, last_rewrite, revision_history
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, dimension) DO UPDATE SET
        value = excluded.value,
        confidence = excluded.confidence,
        weight = excluded.weight,
        evidence = excluded.evidence,
        counter = excluded.counter,
        status = excluded.status,
        unstable = excluded.unstable,
        audit_denied = excluded.audit_denied,
        low_a_streak = excluded.low_a_streak,
        last_updated = excluded.last_updated,
        last_rewrite = excluded.last_rewrite,
        revision_history = excluded.revision_history
    `).run(
      imp.userId,
      imp.dimension,
      imp.value,
      imp.confidence,
      imp.weight,
      jstr(imp.evidence ?? []),
      jstr(imp.counter ?? []),
      imp.status,
      imp.unstable ? 1 : 0,
      imp.auditDenied ? 1 : 0,
      imp.lowAStreak ?? 0,
      iso(imp.lastUpdated),
      iso(imp.lastRewrite),
      jstr(imp.revisionHistory ?? []),
    );
  }

  // ---------- asm ----------

  getAsm(userId) {
    const row = this.db.prepare('SELECT * FROM asm_state WHERE user_id = ?').get(userId);
    if (!row) return null;
    return {
      userId: row.user_id,
      v: row.v,
      a: row.a,
      d: row.d,
      confidence: row.confidence,
      updatedAt: row.updated_at,
      baseline: jparse(row.baseline, null),
      n: Number(row.n),
      lastZ: jparse(row.last_z, null),
    };
  }

  saveAsm(state) {
    this.db.prepare(`
      INSERT INTO asm_state(user_id, v, a, d, confidence, updated_at, baseline, n, last_z)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        v = excluded.v, a = excluded.a, d = excluded.d,
        confidence = excluded.confidence, updated_at = excluded.updated_at,
        baseline = excluded.baseline, n = excluded.n, last_z = excluded.last_z
    `).run(
      state.userId, state.v, state.a, state.d, state.confidence,
      iso(state.updatedAt), jstr(state.baseline), state.n, jstr(state.lastZ),
    );
  }

  // ---------- relation ----------

  ensureRelation(userId, { initialStock = 0.5, declaredType = '未定义', now = new Date() } = {}) {
    this.db.prepare(`
      INSERT OR IGNORE INTO relation(
        user_id, declared_type, declared_at, stock, trend, unresolved, last_repair, open_debts, updated_at
      ) VALUES (?, ?, ?, ?, 0, '[]', NULL, '[]', ?)
    `).run(userId, declaredType, iso(now), initialStock, iso(now));
    return this.getRelation(userId);
  }

  getRelation(userId) {
    const row = this.db.prepare('SELECT * FROM relation WHERE user_id = ?').get(userId);
    if (!row) return null;
    return {
      userId: row.user_id,
      declaredType: row.declared_type,
      declaredAt: row.declared_at,
      stock: row.stock,
      trend: row.trend,
      unresolved: jparse(row.unresolved, []),
      lastRepair: jparse(row.last_repair, null),
      openDebts: jparse(row.open_debts, []),
      updatedAt: row.updated_at,
    };
  }

  saveRelation(rel) {
    this.db.prepare(`
      UPDATE relation SET
        declared_type = ?, declared_at = ?, stock = ?, trend = ?, unresolved = ?,
        last_repair = ?, open_debts = ?, updated_at = ?
      WHERE user_id = ?
    `).run(
      rel.declaredType,
      iso(rel.declaredAt),
      rel.stock,
      rel.trend,
      jstr(rel.unresolved ?? []),
      jstr(rel.lastRepair ?? null),
      jstr(rel.openDebts ?? []),
      iso(rel.updatedAt),
      rel.userId,
    );
  }

  setDeclaredType(userId, declaredType, now) {
    const rel = this.getRelation(userId);
    this.db.prepare(
      'UPDATE relation SET declared_type = ?, declared_at = ?, updated_at = ? WHERE user_id = ?'
    ).run(declaredType, iso(now), iso(now), userId);
    return this.getRelation(userId) ?? rel;
  }

  // ---------- repair ----------

  ensureRepair(userId, now = new Date()) {
    this.db.prepare(
      'INSERT OR IGNORE INTO repair_state(user_id, state, since, attempts) VALUES (?, ?, ?, 0)'
    ).run(userId, 'normal', iso(now));
    return this.getRepair(userId);
  }

  getRepair(userId) {
    const row = this.db.prepare('SELECT * FROM repair_state WHERE user_id = ?').get(userId);
    if (!row) return null;
    return {
      userId: row.user_id,
      state: row.state,
      since: row.since,
      attempts: Number(row.attempts),
    };
  }

  saveRepair(rep) {
    this.db.prepare(
      'UPDATE repair_state SET state = ?, since = ?, attempts = ? WHERE user_id = ?'
    ).run(rep.state, iso(rep.since), rep.attempts, rep.userId);
  }

  // ---------- audits ----------

  createAudit({ userId, impressionId, dimension, valueAtAudit, confidenceAtAudit, createdAt }) {
    const result = this.db.prepare(`
      INSERT INTO audits(user_id, created_at, impression_id, dimension, value_at_audit, confidence_at_audit)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, iso(createdAt), impressionId, dimension, valueAtAudit, confidenceAtAudit);
    return Number(result.lastInsertRowid);
  }

  listAudits(userId, { onlyOpen = false } = {}) {
    const clause = onlyOpen ? 'AND result IS NULL' : '';
    return this.db.prepare(
      `SELECT * FROM audits WHERE user_id = ? ${clause} ORDER BY id ASC`
    ).all(userId).map((r) => ({ ...r }));
  }

  getAudit(auditId) {
    const row = this.db.prepare('SELECT * FROM audits WHERE id = ?').get(auditId);
    return row ? { ...row } : null;
  }

  resolveAudit(auditId, { result, note = null, resolvedAt = new Date() }) {
    this.db.prepare(
      'UPDATE audits SET result = ?, note = ?, resolved_at = ? WHERE id = ?'
    ).run(result, note, iso(resolvedAt), auditId);
  }

  recentAuditStats(userId, limit = 6) {
    const rows = this.db.prepare(
      'SELECT result FROM audits WHERE user_id = ? AND result IS NOT NULL ORDER BY id DESC LIMIT ?'
    ).all(userId, limit);
    return rows.map((r) => r.result);
  }

  // ---------- consolidation ----------

  saveConsolidationRun({ userId, ranAt, trigger, debt, eventsIn, episodesOut, replayed, report = null }) {
    const result = this.db.prepare(`
      INSERT INTO consolidation_runs(
        user_id, ran_at, trigger, debt, events_in, episodes_out, replayed, report
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, iso(ranAt), trigger, debt, eventsIn, episodesOut, replayed, jstr(report));
    return Number(result.lastInsertRowid);
  }

  listConsolidationRuns(userId, { limit = 10 } = {}) {
    return this.db.prepare(
      'SELECT * FROM consolidation_runs WHERE user_id = ? ORDER BY id DESC LIMIT ?'
    ).all(userId, limit).map((row) => ({ ...row, report: jparse(row.report, null) }));
  }

  saveEpisode(episode) {
    const result = this.db.prepare(`
      INSERT INTO episodes(
        user_id, run_id, t0, t1, event_ids, dominant_type,
        mean_v, mean_a, peak_salience, importance, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      episode.userId,
      episode.runId ?? null,
      iso(episode.t0),
      iso(episode.t1),
      jstr(episode.eventIds ?? []),
      episode.dominantType,
      episode.meanV,
      episode.meanA,
      episode.peakSalience,
      episode.importance,
      episode.summary,
      iso(episode.createdAt ?? new Date()),
    );
    return Number(result.lastInsertRowid);
  }

  listEpisodes(userId, { limit = 100 } = {}) {
    return this.db.prepare(
      'SELECT * FROM episodes WHERE user_id = ? ORDER BY t1 DESC LIMIT ?'
    ).all(userId, limit).map((row) => ({
      id: Number(row.id),
      userId: row.user_id,
      runId: row.run_id == null ? null : Number(row.run_id),
      t0: row.t0,
      t1: row.t1,
      eventIds: jparse(row.event_ids, []),
      dominantType: row.dominant_type,
      meanV: row.mean_v,
      meanA: row.mean_a,
      peakSalience: row.peak_salience,
      importance: row.importance,
      summary: row.summary,
      createdAt: row.created_at,
    }));
  }

  getEngramStrengths(userId) {
    return this.db.prepare(
      'SELECT event_id, strength, last_active FROM engram_strength WHERE user_id = ?'
    ).all(userId).map((row) => ({
      eventId: Number(row.event_id),
      strength: row.strength,
      lastActive: row.last_active,
    }));
  }

  saveEngramStrength(userId, eventId, strength, lastActive = null) {
    this.db.prepare(`
      INSERT INTO engram_strength(user_id, event_id, strength, last_active)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, event_id) DO UPDATE SET
        strength = excluded.strength,
        last_active = excluded.last_active
    `).run(userId, eventId, strength, lastActive ? iso(lastActive) : null);
  }

  // ---------- agents ----------

  upsertAgent(agent) {
    const agentId = String(agent?.agentId ?? '').trim();
    const name = String(agent?.name ?? '').trim();
    if (!agentId) throw new Error('upsertAgent requires a non-empty agentId');
    if (!name) throw new Error('upsertAgent requires a non-empty name');

    const nowTs = iso(agent.now ?? new Date());
    const existing = this.getAgent(agentId);
    const role = agent.role !== undefined ? String(agent.role) : (existing?.role ?? 'assistant');
    const personaSummary = agent.personaSummary !== undefined
      ? String(agent.personaSummary)
      : (existing?.personaSummary ?? '');
    const styleTraits = agent.styleTraits !== undefined
      ? [...agent.styleTraits]
      : (existing?.styleTraits ?? []);
    const boundaries = agent.boundaries !== undefined
      ? [...agent.boundaries]
      : (existing?.boundaries ?? []);
    const sharedMemes = agent.sharedMemes !== undefined
      ? [...agent.sharedMemes]
      : (existing?.sharedMemes ?? []);
    const growthNotes = agent.growthNotes !== undefined
      ? [...agent.growthNotes]
      : (existing?.growthNotes ?? []);
    const createdAt = existing?.createdAt ?? nowTs;

    this.db.prepare(`
      INSERT INTO agents(
        agent_id, name, role, persona_summary, style_traits, boundaries,
        shared_memes, growth_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        name = excluded.name,
        role = excluded.role,
        persona_summary = excluded.persona_summary,
        style_traits = excluded.style_traits,
        boundaries = excluded.boundaries,
        shared_memes = excluded.shared_memes,
        growth_notes = excluded.growth_notes,
        updated_at = excluded.updated_at
    `).run(
      agentId,
      name,
      role,
      personaSummary,
      jstr(styleTraits),
      jstr(boundaries),
      jstr(sharedMemes),
      jstr(growthNotes),
      createdAt,
      nowTs,
    );
    return this.getAgent(agentId);
  }

  getAgent(agentId) {
    const row = this.db.prepare('SELECT * FROM agents WHERE agent_id = ?').get(agentId);
    return rowToAgent(row);
  }

  listAgents() {
    return this.db.prepare(
      'SELECT * FROM agents ORDER BY created_at ASC, agent_id ASC'
    ).all().map(rowToAgent);
  }

  appendAgentGrowth(agentId, note, now = new Date()) {
    const agent = this.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    const text = String(note ?? '').trim();
    if (!text) throw new Error('appendAgentGrowth requires a non-empty note');
    const nowTs = iso(now);
    const growthNotes = [...agent.growthNotes, { ts: nowTs, note: text }];
    this.db.prepare(
      'UPDATE agents SET growth_notes = ?, updated_at = ? WHERE agent_id = ?'
    ).run(jstr(growthNotes), nowTs, agentId);
    return this.getAgent(agentId);
  }

  addSharedMeme(agentId, meme, now = new Date()) {
    const agent = this.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    const text = String(meme ?? '').trim();
    if (!text) throw new Error('addSharedMeme requires a non-empty meme');
    const nowTs = iso(now);
    const sharedMemes = agent.sharedMemes.includes(text)
      ? agent.sharedMemes
      : [...agent.sharedMemes, text];
    this.db.prepare(
      'UPDATE agents SET shared_memes = ?, updated_at = ? WHERE agent_id = ?'
    ).run(jstr(sharedMemes), nowTs, agentId);
    return this.getAgent(agentId);
  }

  // ---------- neuron_state ----------

  getNeuronState(userId) {
    const row = this.db.prepare(
      'SELECT * FROM neuron_state WHERE user_id = ?'
    ).get(userId);
    if (!row) return null;
    return {
      userId: row.user_id,
      state: jparse(row.state_json, null),
      updatedAt: row.updated_at,
    };
  }

  saveNeuronState(userId, state, now = new Date()) {
    const ts = iso(now);
    this.db.prepare(`
      INSERT INTO neuron_state(user_id, state_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        state_json = excluded.state_json,
        updated_at = excluded.updated_at
    `).run(userId, jstr(state), ts);
    return this.getNeuronState(userId);
  }

  // ---------- agent_traits ----------

  listAgentTraits(agentId) {
    return this.db.prepare(
      'SELECT * FROM agent_traits WHERE agent_id = ? ORDER BY trait ASC'
    ).all(agentId).map(rowToAgentTrait);
  }

  saveAgentTrait(row) {
    const agentId = row.agentId ?? row.agent_id;
    const trait = row.trait;
    const lastUpdated = iso(row.lastUpdated ?? row.last_updated ?? new Date());
    this.db.prepare(`
      INSERT INTO agent_traits(
        agent_id, trait, value, confidence, weight, evidence, counter, last_updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, trait) DO UPDATE SET
        value = excluded.value,
        confidence = excluded.confidence,
        weight = excluded.weight,
        evidence = excluded.evidence,
        counter = excluded.counter,
        last_updated = excluded.last_updated
    `).run(
      agentId,
      trait,
      row.value,
      row.confidence,
      row.weight,
      jstr(row.evidence ?? []),
      jstr(row.counter ?? []),
      lastUpdated,
    );
    const saved = this.db.prepare(
      'SELECT * FROM agent_traits WHERE agent_id = ? AND trait = ?'
    ).get(agentId, trait);
    return rowToAgentTrait(saved);
  }

  // ---------- stats ----------

  stats(userId) {
    const events = this.db.prepare('SELECT COUNT(*) AS n FROM events WHERE user_id = ?')
      .get(userId).n;
    const impressions = this.db.prepare('SELECT COUNT(*) AS n FROM impressions WHERE user_id = ?')
      .get(userId).n;
    const audits = this.db.prepare('SELECT COUNT(*) AS n FROM audits WHERE user_id = ?')
      .get(userId).n;
    const turns = this.db.prepare('SELECT COUNT(*) AS n FROM turns WHERE user_id = ?')
      .get(userId).n;
    return {
      events: Number(events),
      impressions: Number(impressions),
      audits: Number(audits),
      turns: Number(turns),
    };
  }
}

export { SCHEMA, resolveScopeUserId };
