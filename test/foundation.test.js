import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Store } from '../src/evidence/store.js';
import { exportDatabaseJsonl, importDatabaseJsonl } from '../src/evidence/export.js';
import { tokenEstimate, truncateToTokens } from '../src/core/util.js';
import { loadConfig } from '../src/core/config.js';
import { saveWorkMemory, searchWorkMemories } from '../src/memory/work/ledger.js';
import { saveHandoff } from '../src/memory/work/handoff.js';

function makeTempDir(prefix = 'rm-foundation-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('WAL mode, busy_timeout, foreign_keys and concurrent multi-connection writes', async () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'concurrent.db');
  const s1 = new Store(dbPath);
  const s2 = new Store(dbPath);
  try {
    const mode = s1.db.prepare('PRAGMA journal_mode').get();
    assert.equal(String(mode.journal_mode).toLowerCase(), 'wal');

    const timeout = s1.db.prepare('PRAGMA busy_timeout').get();
    assert.equal(Number(timeout.timeout), 5000);

    const fk = s1.db.prepare('PRAGMA foreign_keys').get();
    assert.equal(Number(fk.foreign_keys), 1);

    s1.ensureUser('u1');
    s2.ensureUser('u2');

    // Interleaved concurrent writes across two connections on the same file DB
    const tasks = [];
    for (let i = 0; i < 40; i += 1) {
      tasks.push(
        Promise.resolve().then(() => {
          const store = i % 2 === 0 ? s1 : s2;
          const uid = i % 2 === 0 ? 'u1' : 'u2';
          store.addTurn({
            userId: uid,
            sessionId: 'wal-test',
            ts: new Date(Date.now() + i * 10),
            role: 'user',
            text: `concurrent message #${i}`,
          });
        })
      );
    }
    await Promise.all(tasks);

    assert.equal(s1.listTurns('u1', 100).length, 20);
    assert.equal(s2.listTurns('u2', 100).length, 20);
  } finally {
    s1.close();
    s2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config/default.json exposes unified defaults without breaking existing keys', () => {
  const cfg = loadConfig();
  assert.deepEqual(cfg.defaults, { userId: 'boss', agentId: 'hakimi' });
  assert.ok(cfg.storage.dbPath.endsWith('relationship-memory.db'));
  assert.equal(cfg.context.tokenBudget, 450);
});

test('CJK-aware tokenEstimate and truncateToTokens budget invariant', () => {
  assert.equal(tokenEstimate(''), 0);
  assert.equal(tokenEstimate(null), 0);

  // ASCII: ~0.25 tokens/char -> 40 ASCII chars = 10 tokens
  const ascii40 = 'a'.repeat(40);
  assert.equal(tokenEstimate(ascii40), 10);

  // CJK: ~1.05 tokens/char -> 10 CJK chars = ceil(10.5) = 11 tokens
  const cjk10 = '今天天气真不错呀哈哈';
  assert.equal(tokenEstimate(cjk10), 11);
  assert.ok(tokenEstimate(cjk10) > tokenEstimate('a'.repeat(10)));

  // Mixed CJK + ASCII
  const mixed = 'Hello 世界, testing 情感记忆系统 2026!';
  assert.equal(tokenEstimate(mixed), tokenEstimate(mixed, 1.6));

  // Budget invariant across diverse texts and budgets
  const samples = [
    '',
    'hello world',
    'a'.repeat(300),
    '情感记忆与关系状态系统是一套本地优先的长期记忆引擎。'.repeat(10),
    'Mixed 中英文 + Emoji 🚀🎉✨ and numbers 1234567890! '.repeat(8),
  ];
  const budgets = [0, 1, 2, 3, 5, 10, 25, 60, 200];

  for (const text of samples) {
    for (const budget of budgets) {
      const out = truncateToTokens(text, budget);
      const est = tokenEstimate(out);
      assert.ok(
        est <= budget,
        `Invariant violated: tokenEstimate(${JSON.stringify(out)})=${est} > budget=${budget}`
      );
      if (tokenEstimate(text) <= budget) {
        assert.equal(out, text);
      }
    }
  }
});

test('neuron_state and agent_traits CRUD', () => {
  const store = new Store(':memory:');
  try {
    // neuron_state
    assert.equal(store.getNeuronState('boss'), null);
    const t1 = '2026-04-01T10:00:00.000Z';
    const saved1 = store.saveNeuronState('boss', { tick: 12, modulators: { da: 0.62, cort: 0.2 } }, t1);
    assert.equal(saved1.userId, 'boss');
    assert.equal(saved1.state.tick, 12);
    assert.equal(saved1.state.modulators.da, 0.62);
    assert.equal(saved1.updatedAt, t1);

    const t2 = '2026-04-01T10:05:00.000Z';
    const saved2 = store.saveNeuronState('boss', { tick: 15, modulators: { da: 0.71, cort: 0.15 } }, t2);
    assert.equal(saved2.state.tick, 15);
    assert.equal(saved2.updatedAt, t2);
    assert.equal(store.getNeuronState('boss').state.tick, 15);

    // agent_traits
    assert.deepEqual(store.listAgentTraits('hakimi'), []);
    const trait1 = store.saveAgentTrait({
      agentId: 'hakimi',
      trait: 'warmth',
      value: 0.78,
      confidence: 0.65,
      weight: 2.4,
      evidence: ['ev-1', 'ev-2'],
      counter: [],
      lastUpdated: t1,
    });
    assert.equal(trait1.agentId, 'hakimi');
    assert.equal(trait1.trait, 'warmth');
    assert.deepEqual(trait1.evidence, ['ev-1', 'ev-2']);

    store.saveAgentTrait({
      agentId: 'hakimi',
      trait: 'directness',
      value: 0.82,
      confidence: 0.7,
      weight: 3.0,
      evidence: ['ev-3'],
      counter: ['ev-4'],
      lastUpdated: t1,
    });
    // Upsert existing trait
    store.saveAgentTrait({
      agentId: 'hakimi',
      trait: 'warmth',
      value: 0.85,
      confidence: 0.75,
      weight: 3.2,
      evidence: ['ev-1', 'ev-2', 'ev-5'],
      counter: [],
      lastUpdated: t2,
    });
    // Different agent isolation
    store.saveAgentTrait({
      agentId: 'other',
      trait: 'warmth',
      value: 0.3,
      confidence: 0.4,
      weight: 1.0,
      lastUpdated: t1,
    });

    const traits = store.listAgentTraits('hakimi');
    assert.equal(traits.length, 2);
    assert.equal(traits[0].trait, 'directness');
    assert.equal(traits[1].trait, 'warmth');
    assert.equal(traits[1].value, 0.85);
    assert.deepEqual(traits[1].evidence, ['ev-1', 'ev-2', 'ev-5']);
    assert.equal(store.listAgentTraits('other').length, 1);
  } finally {
    store.close();
  }
});

test('exportDatabaseJsonl and importDatabaseJsonl round-trip (plain + AES-256-GCM encrypted)', () => {
  const dir = makeTempDir();
  const srcPath = path.join(dir, 'src.db');
  const plainFile = path.join(dir, 'backup.jsonl');
  const encFile = path.join(dir, 'backup.enc.jsonl');
  const dstPlainPath = path.join(dir, 'dst-plain.db');
  const dstEncPath = path.join(dir, 'dst-enc.db');

  const src = new Store(srcPath);
  try {
    const now = '2026-04-02T08:00:00.000Z';
    src.ensureUser('boss', now);
    src.upsertAgent({
      agentId: 'hakimi',
      name: '哈基米',
      role: '研发搭档',
      personaSummary: '务实且有温度',
      styleTraits: ['简洁', '直接'],
      now,
    });
    src.saveAgentTrait({
      agentId: 'hakimi',
      trait: 'reliability',
      value: 0.9,
      confidence: 0.8,
      weight: 4.0,
      evidence: ['e1'],
      counter: [],
      lastUpdated: now,
    });
    src.addTurn({ userId: 'boss', sessionId: 's1', ts: now, role: 'user', text: '测试导出导入闭环' });
    const ev = src.addEvent({
      userId: 'boss',
      ts: now,
      type: 'support',
      summary: '一起完成了存储层升级',
      valence: 0.7,
      arousal: 0.5,
      dominance: 0.6,
      salience: 0.8,
      reliability: 0.9,
      obs: { reliability: 0.85 },
    });
    src.saveImpression({
      userId: 'boss',
      dimension: 'reliability',
      value: 0.85,
      confidence: 0.72,
      weight: 2.5,
      evidence: [ev.id],
      counter: [],
      status: 'active',
      lastUpdated: now,
      lastRewrite: now,
    });
    src.saveAsm({
      userId: 'boss',
      v: 0.4,
      a: 0.45,
      d: 0.6,
      confidence: 0.7,
      updatedAt: now,
      baseline: { v: 0.1, a: 0.4, d: 0.55 },
      n: 3,
      lastZ: { v: 0.5, a: 0.2, d: 0.1 },
    });
    src.ensureRelation('boss', { initialStock: 0.68, declaredType: '协作伙伴', now });
    src.ensureRepair('boss', now);
    src.createAudit({
      userId: 'boss',
      impressionId: 1,
      dimension: 'reliability',
      valueAtAudit: 0.85,
      confidenceAtAudit: 0.72,
      createdAt: now,
    });
    src.saveEpisode({
      userId: 'boss',
      t0: now,
      t1: now,
      eventIds: [ev.id],
      dominantType: 'support',
      meanV: 0.7,
      meanA: 0.5,
      peakSalience: 0.8,
      importance: 0.75,
      summary: '存储层升级记忆片段',
      createdAt: now,
    });
    src.saveEngramStrength('boss', ev.id, 0.92, now);
    src.saveNeuronState('boss', { tick: 9, modulators: { da: 0.55 } }, now);
    saveWorkMemory(src, {
      agentId: 'hakimi',
      userId: 'boss',
      project: 'core',
      kind: 'decision',
      title: '启用 SQLite WAL 模式',
      content: '避免多进程并发读写出现 SQLITE_BUSY 锁冲突',
      tags: ['sqlite', 'wal'],
      importance: 0.9,
      now,
    });
    saveHandoff(src, {
      agentId: 'hakimi',
      userId: 'boss',
      project: 'core',
      goal: '完成 Wave 1 基础与存储层',
      completed: ['WAL', 'tokenEstimate'],
      nextStep: '交接给 Wave 2',
      now,
    });

    // 1. Plain JSONL export & import
    const expPlain = exportDatabaseJsonl(src, plainFile);
    assert.equal(expPlain.encrypted, false);
    assert.ok(expPlain.totalRows >= 16);
    const firstLine = JSON.parse(fs.readFileSync(plainFile, 'utf8').split('\n')[0]);
    assert.equal(firstLine.meta.version, 1);
    assert.ok(firstLine.meta.exportedAt);

    const dstPlain = new Store(dstPlainPath);
    try {
      const impPlain = importDatabaseJsonl(dstPlain, plainFile);
      assert.equal(impPlain.encrypted, false);
      assert.equal(impPlain.totalRows, expPlain.totalRows);
      assert.equal(dstPlain.getUser('boss').user_id, 'boss');
      assert.equal(dstPlain.getAgent('hakimi').name, '哈基米');
      assert.equal(dstPlain.listAgentTraits('hakimi')[0].value, 0.9);
      assert.equal(dstPlain.getNeuronState('boss').state.tick, 9);
      assert.equal(dstPlain.listEvents('boss').length, 1);
      assert.equal(dstPlain.listEpisodes('boss').length, 1);

      // Verify FTS5 rebuilt cleanly and search works
      const hits = searchWorkMemories(dstPlain, {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'core',
        q: 'SQLite WAL',
      });
      assert.equal(hits.length, 1);
      assert.equal(hits[0].title, '启用 SQLite WAL 模式');

      // Re-importing same file is idempotent and keeps FTS5 clean
      importDatabaseJsonl(dstPlain, plainFile);
      const hitsAfterReimport = searchWorkMemories(dstPlain, {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'core',
        q: 'SQLite WAL',
      });
      assert.equal(hitsAfterReimport.length, 1);
    } finally {
      dstPlain.close();
    }

    // 2. AES-256-GCM encrypted export & import
    const passphrase = 'correct-horse-battery-staple';
    const expEnc = exportDatabaseJsonl(src, encFile, { passphrase });
    assert.equal(expEnc.encrypted, true);

    const rawEncText = fs.readFileSync(encFile, 'utf8');
    assert.equal(rawEncText.includes('哈基米'), false, 'Encrypted output must not leak plaintext');
    assert.equal(rawEncText.includes('SQLite WAL'), false, 'Encrypted output must not leak plaintext');

    const dstEnc = new Store(dstEncPath);
    try {
      // Missing passphrase rejected
      assert.throws(
        () => importDatabaseJsonl(dstEnc, encFile),
        /passphrase/i
      );

      // Wrong passphrase rejected
      assert.throws(
        () => importDatabaseJsonl(dstEnc, encFile, { passphrase: 'wrong-passphrase' }),
        /decrypt|passphrase/i
      );

      // Correct passphrase succeeds
      const impEnc = importDatabaseJsonl(dstEnc, encFile, { passphrase });
      assert.equal(impEnc.encrypted, true);
      assert.equal(impEnc.totalRows, expEnc.totalRows);
      assert.equal(dstEnc.getAgent('hakimi').name, '哈基米');
      assert.equal(dstEnc.getNeuronState('boss').state.modulators.da, 0.55);
      const encHits = searchWorkMemories(dstEnc, {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'core',
        q: 'SQLite WAL',
      });
      assert.equal(encHits.length, 1);
    } finally {
      dstEnc.close();
    }
  } finally {
    src.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
