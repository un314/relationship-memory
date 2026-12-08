import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/core/config.js';
import { readCues } from '../src/perception/extract.js';
import { appraise, readAndAppraise } from '../src/appraisal/appraise.js';

const cfg = loadConfig({ storage: { dbPath: ':memory:' } });

test('感知层只给线索，不给情绪标签或 VAD', () => {
  const cues = readCues('你刚才那句话真让我火大，我不想跟你说话了');
  const keys = Object.keys(cues);
  assert.ok(!keys.includes('v') && !keys.includes('a') && !keys.includes('d'));
  assert.ok(cues.polarity < 0);
  assert.ok(cues.intensity > 0.2);
  assert.equal(cues.agency.lead, 'other');
});

test('评价层把线索合成为可解释的评价变量', () => {
  const cues = readCues('你答应我的事又没做到，我很失望');
  const appraisal = appraise({ cues, type: 'conflict', relation: { stock: 0.4 }, cfg });
  assert.ok(appraisal.relevance > 0.5);
  assert.ok(appraisal.congruence <= -0.35);
  assert.ok(appraisal.coping >= 0 && appraisal.coping <= 1);
  assert.ok(appraisal.normImpact < 0, '规范线索在负面事件上产生负冲击');
});

test('VAD 只能由评价推导：同文本下冲突比普通事件效价更低', () => {
  const text = '你这样做我很不舒服';
  const casual = readAndAppraise(text, { type: 'casual', relation: { stock: 0.5 }, cfg });
  const conflict = readAndAppraise(text, { type: 'conflict', relation: { stock: 0.5 }, cfg });
  assert.equal(casual.affect.v > conflict.affect.v, true);
  assert.ok(conflict.affect.a >= 0 && conflict.affect.a <= 1);
  assert.ok(conflict.affect.d >= 0 && conflict.affect.d <= 1);
});
