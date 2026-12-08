import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Store, Engine, loadConfig, saveWorkMemory, saveHandoff } from '../src/index.js';

const NIGHTLY_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'nightly-maintenance.js');
const DAY_MS = 86_400_000;

function makeTempDir(prefix = 'rm-nightly-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runNightlyCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [NIGHTLY_BIN, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

function seedEvents(store, userId, now) {
  const items = [
    { days: 4, type: 'conflict', v: -0.75, a: 0.8, salience: 0.9, summary: '被同事甩锅，心里很憋屈' },
    { days: 2, type: 'disclosure', v: 0.4, a: 0.45, salience: 0.75, summary: '聊到以前养过一只橘猫' },
    { days: 1, type: 'casual', v: 0.1, a: 0.3, salience: 0.3, summary: '今天喝了一杯热美式' },
  ];
  for (const item of items) {
    store.addEvent({
      userId,
      ts: new Date(now.getTime() - item.days * DAY_MS),
      type: item.type,
      summary: item.summary,
      valence: item.v,
      arousal: item.a,
      dominance: 0.5,
      salience: item.salience,
      reliability: 1,
      repaired: false,
      wasNegative: item.v < 0,
    });
  }
}

test('nightly-maintenance: integrity check, VACUUM INTO hot backup, health stats, and valid JSON output', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'test.db');
  const backupDir = path.join(dir, 'backups');

  try {
    const cfg = loadConfig({ neuron: { enabled: false } });
    const store = new Store(dbPath);
    try {
      const engine = new Engine({ store, cfg, agentId: 'hakimi', userId: 'boss', llm: null });
      engine.turn('今天忙了一天，不过终于把测试跑通了！', { now: new Date('2026-12-08T10:00:00.000Z') });
      saveWorkMemory(store, {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        kind: 'fact',
        title: 'Backup rule',
        content: 'Use VACUUM INTO for hot SQLite backups.',
      });
      saveHandoff(store, {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        goal: 'Verify nightly maintenance',
        nextStep: 'Inspect backup file',
      });
    } finally {
      store.close();
    }

    const res = runNightlyCli([
      '--db', dbPath,
      '--backup-dir', backupDir,
      '--force',
      '--json',
    ]);
    assert.equal(res.status, 0, res.stderr);

    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.integrityCheck, 'ok');
    assert.equal(report.backup.skipped, false);
    assert.match(report.backup.filename, /^relationship-memory-\d{8}-\d{6}(?:-\d+)?\.db$/);
    assert.equal(fs.existsSync(report.backup.path), true);
    assert.ok(report.backup.sizeBytes > 0);

    // Verify backup is an independent readable SQLite database with intact schema and data
    const backupDb = new DatabaseSync(report.backup.path);
    try {
      const check = backupDb.prepare('PRAGMA integrity_check').get();
      assert.equal(check.integrity_check, 'ok');
      const wmCount = Number(backupDb.prepare('SELECT COUNT(*) AS n FROM work_memories').get().n);
      assert.equal(wmCount, 1);
    } finally {
      backupDb.close();
    }

    assert.ok(report.health.dbSizeBytes > 0);
    assert.equal(report.health.openHandoffs, 1);
    assert.equal(report.health.workMemories, 1);
    assert.ok(report.health.events >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nightly-maintenance: rolling retention pruning (--keep 2 with 4 backups leaves 2)', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'test.db');
  const backupDir = path.join(dir, 'backups');

  try {
    const store = new Store(dbPath);
    store.ensureUser('boss');
    store.close();

    fs.mkdirSync(backupDir, { recursive: true });
    const oldBackups = [
      'relationship-memory-20260101-033000.db',
      'relationship-memory-20260102-033000.db',
      'relationship-memory-20260103-033000.db',
    ];
    for (const name of oldBackups) {
      fs.writeFileSync(path.join(backupDir, name), 'dummy');
    }
    // Unrelated file must be preserved
    fs.writeFileSync(path.join(backupDir, 'keep-me.txt'), 'unrelated');

    // Creating 1 new backup brings total to 4; --keep 2 must prune the 2 oldest and leave 2
    const res = runNightlyCli([
      '--db', dbPath,
      '--backup-dir', backupDir,
      '--keep', '2',
      '--skip-consolidate',
      '--json',
    ]);
    assert.equal(res.status, 0, res.stderr);

    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.backup.prunedCount, 2);
    assert.deepEqual(report.backup.prunedFiles, [
      'relationship-memory-20260101-033000.db',
      'relationship-memory-20260102-033000.db',
    ]);
    assert.equal(report.backup.retainedCount, 2);

    const remainingDbs = fs.readdirSync(backupDir)
      .filter((n) => n.endsWith('.db'))
      .sort();
    assert.equal(remainingDbs.length, 2);
    assert.equal(remainingDbs.includes('relationship-memory-20260103-033000.db'), true);
    assert.equal(remainingDbs.includes(report.backup.filename), true);
    assert.equal(fs.existsSync(path.join(backupDir, 'keep-me.txt')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nightly-maintenance: runs sleep_consolidate across multiple subjects without deleting events', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'test.db');
  const backupDir = path.join(dir, 'backups');
  const now = new Date();

  try {
    const store = new Store(dbPath);
    try {
      seedEvents(store, 'boss', now);
      seedEvents(store, 'agent:hakimi::boss', now);
    } finally {
      store.close();
    }

    const res = runNightlyCli([
      '--db', dbPath,
      '--backup-dir', backupDir,
      '--force',
      '--json',
    ]);
    assert.equal(res.status, 0, res.stderr);

    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.consolidation.skipped, false);
    assert.equal(report.consolidation.subjectsCount, 2);
    assert.equal(report.consolidation.consolidatedCount, 2);
    assert.equal(report.consolidation.skippedCount, 0);

    const bySubject = new Map(report.consolidation.subjects.map((s) => [s.scopeUserId, s]));
    assert.equal(bySubject.get('boss').agentId, 'default');
    assert.equal(bySubject.get('boss').userId, 'boss');
    assert.equal(bySubject.get('boss').eventsIn, 3);
    assert.ok(bySubject.get('boss').episodesOut >= 1);

    assert.equal(bySubject.get('agent:hakimi::boss').agentId, 'hakimi');
    assert.equal(bySubject.get('agent:hakimi::boss').userId, 'boss');
    assert.equal(bySubject.get('agent:hakimi::boss').eventsIn, 3);
    assert.ok(bySubject.get('agent:hakimi::boss').episodesOut >= 1);

    // Original events are never deleted
    assert.equal(report.health.events, 6);

    const verifyStore = new Store(dbPath);
    try {
      const runs = verifyStore.listConsolidationRuns('agent:hakimi::boss');
      assert.equal(runs.length, 1);
      assert.equal(runs[0].trigger, 'nightly');
    } finally {
      verifyStore.close();
    }

    // Subsequent run without --force skips cleanly when no new events exist
    const secondRes = runNightlyCli([
      '--db', dbPath,
      '--skip-backup',
      '--json',
    ]);
    assert.equal(secondRes.status, 0, secondRes.stderr);
    const secondReport = JSON.parse(secondRes.stdout);
    assert.equal(secondReport.backup.skipped, true);
    assert.equal(secondReport.consolidation.skippedCount, 2);
    assert.equal(secondReport.consolidation.consolidatedCount, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nightly-maintenance: fails clearly on corrupted SQLite database', () => {
  const dir = makeTempDir();
  const corruptDb = path.join(dir, 'corrupt.db');

  try {
    fs.writeFileSync(corruptDb, 'corrupted-not-a-sqlite-header');
    const res = runNightlyCli(['--db', corruptDb, '--json']);
    assert.notEqual(res.status, 0);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
