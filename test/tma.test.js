import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/core/config.js';
import { Store } from '../src/evidence/store.js';
import { archiveMemory, decayFactor, tierOf } from '../src/memory/ledger/tma.js';
import { DAY_MS } from '../src/core/util.js';

const cfg = loadConfig();
const NOW = new Date('2027-06-01T00:00:00Z');

function event({ id = 1, ageDays = 0, arousal = 0, salience = 0.8 }) {
  return {
    id,
    ts: new Date(NOW.getTime() - ageDays * DAY_MS).toISOString(),
    type: 'casual',
    summary: `事件 ${id}`,
    valence: 0.2,
    arousal,
    salience,
    reliability: 1,
    archived: false,
  };
}

test('180 天衰减到一半，365 天约四分之一', () => {
  assert.ok(Math.abs(decayFactor(event({ ageDays: 180 }), NOW, cfg) - 0.5) < 0.001);
  assert.ok(Math.abs(decayFactor(event({ ageDays: 365 }), NOW, cfg) - 0.25) < 0.01);
});

test('高唤醒事件衰减更慢', () => {
  const calm = decayFactor(event({ ageDays: 180, arousal: 0 }), NOW, cfg);
  const intense = decayFactor(event({ ageDays: 180, arousal: 0.9 }), NOW, cfg);
  assert.ok(intense > calm);
});

test('分层阈值：30 天热、180 天温、之后冷', () => {
  assert.equal(tierOf(event({ ageDays: 10 }), NOW, cfg), 'L0_hot');
  assert.equal(tierOf(event({ ageDays: 60 }), NOW, cfg), 'L1_warm');
  assert.equal(tierOf(event({ ageDays: 200 }), NOW, cfg), 'L2_cold');
});

test('归档生成月档/半年档，但原文一条不删', () => {
  const store = new Store(':memory:');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmem-archive-'));
  store.ensureUser('u', new Date(NOW.getTime() - 300 * DAY_MS));

  const old = store.addEvent({
    userId: 'u',
    ts: new Date(NOW.getTime() - 220 * DAY_MS),
    type: 'conflict',
    summary: '一次旧冲突',
    valence: -0.6,
    arousal: 0.8,
    dominance: 0.5,
    salience: 0.9,
    reliability: 0.9,
    repaired: false,
    obs: { emotional_stability: 0.2 },
  });
  const warm = store.addEvent({
    userId: 'u',
    ts: new Date(NOW.getTime() - 60 * DAY_MS),
    type: 'casual',
    summary: '一次较近的经历',
    valence: 0.3,
    arousal: 0.3,
    dominance: 0.5,
    salience: 0.6,
    reliability: 0.8,
    repaired: false,
    obs: { warmth: 0.65 },
  });

  const before = store.listEvents('u');
  const result = archiveMemory(store, 'u', cfg, NOW, tempDir);
  const after = store.listEvents('u');

  assert.equal(before.length, 2);
  assert.equal(after.length, 2, '原始事件必须保留');
  assert.equal(result.keptOriginals, true);
  assert.ok(result.files.length >= 2, '至少月档 + 半年档');
  assert.equal(store.getEvent(old.id).archived, true);
  assert.equal(store.getEvent(warm.id).archived, false, '仅超过 180 天的才标记归档');

  const monthFile = result.files.find((f) => /2026-10\.md$/.test(f));
  assert.ok(monthFile, '应生成 2026-10 月档');
  const content = fs.readFileSync(monthFile, 'utf8');
  assert.ok(content.includes('一次旧冲突'));
  assert.ok(content.includes('事件数'));

  store.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});
