import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/core/config.js';
import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { DAY_MS } from '../src/core/util.js';

const cfg = loadConfig({ storage: { dbPath: ':memory:' } });

const T0 = new Date('2026-10-01T20:00:00Z');
const at = (ms) => new Date(T0.getTime() + ms);

test('一次冲突 → 道歉 → 归因：状态复位、情感中性化、事实保留', () => {
  const store = new Store(':memory:');
  const engine = new Engine({ store, cfg, userId: 'u' });
  engine.setDeclaredType('朋友', T0);

  engine.turn('今天跟你聊天很舒服，谢谢你', { now: T0 });
  const conflict = engine.turn('你刚才那句话真让我火大，我不想跟你说话了', {
    now: at(10 * 60_000),
  });
  assert.equal(conflict.repair.after, 'low_response');
  assert.equal(conflict.event.type, 'conflict');
  assert.equal(conflict.relation.unresolved.length, 1);

  const conflictId = conflict.event.id;
  const apology = engine.turn('对不起，我不该冲你发火', { now: at(20 * 60_000) });
  assert.equal(apology.repair.after, 'pending_account');

  const account = engine.turn('因为我今天被老板骂了，当时心里特别憋屈，就迁怒你了', {
    now: at(30 * 60_000),
  });
  assert.equal(account.repair.reset, true);
  assert.equal(account.repair.after, 'normal');
  assert.ok(account.repair.neutralized.includes(conflictId));
  assert.equal(account.relation.unresolved.length, 0);

  const repairedEvent = store.getEvent(conflictId);
  assert.equal(repairedEvent.repaired, true);
  assert.equal(repairedEvent.wasNegative, true);
  assert.equal(repairedEvent.valence, 0, '情感轨中性化');
  assert.ok(repairedEvent.summary.includes('火大'), '事实轨保留原文');

  assert.equal(store.getRelation('u').declaredType, '朋友');
  store.close();
});

test('修复需要归因说明，单纯安抚不会复位', () => {
  const store = new Store(':memory:');
  const engine = new Engine({ store, cfg, userId: 'u2' });

  engine.turn('你根本没用，我不想跟你说话', { now: T0 });
  const apology = engine.turn('对不起', { now: at(60_000) });
  assert.equal(apology.repair.after, 'pending_account');

  const vague = engine.turn('别生气了，好不好', { now: at(120_000) });
  assert.equal(vague.repair.after, 'low_response');
  assert.equal(vague.repair.reset, false);
  store.close();
});

test('三日核对会生成待确认条目，并能确认/否认', () => {
  const store = new Store(':memory:');
  const engine = new Engine({ store, cfg, userId: 'u3' });
  engine.turn('今天跟你聊天很舒服，谢谢你', { now: T0 });

  const later = engine.turn('今天状态不错，谢谢你', { now: at(4 * DAY_MS) });
  assert.ok(later.audit.created.length >= 1, '到期应创建核对条目');

  const first = later.audit.created[0];
  const confirmed = engine.auditResolve(first.auditId, 'confirm', {
    note: '确认',
    now: at(4 * DAY_MS + 60_000),
  });
  assert.ok(confirmed.updated.confidence >= confirmed.prior.confidence);

  const second = later.audit.created[1];
  if (second) {
    const denied = engine.auditResolve(second.auditId, 'deny', {
      now: at(4 * DAY_MS + 120_000),
    });
    assert.ok(denied.updated.confidence < denied.prior.confidence);
    assert.equal(store.getImpression('u3', second.dimension).auditDenied, true);
  }
  store.close();
});

test('注入卡在 token 预算内，且带约束声明', () => {
  const store = new Store(':memory:');
  const engine = new Engine({ store, cfg, userId: 'u4' });
  const trace = engine.turn('今天工作特别累，不过跟你聊完舒服一点了，谢谢你', { now: T0 });

  assert.ok(trace.injection.tokens <= cfg.context.tokenBudget);
  assert.ok(trace.promptPayload.context.includes('情感状态'));
  assert.ok(trace.promptPayload.system.includes('no phenomenal experience'));
  assert.ok(trace.promptPayload.system.includes('关系类型由用户声明'));
  store.close();
});
