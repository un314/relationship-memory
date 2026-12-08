import test from 'node:test';
import assert from 'node:assert/strict';

import { EngramIndex, sparseCode } from '../src/memory/encode/engram.js';
import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';

const DAY = 86_400_000;
const event = (id, summary, { days = 100, v = 0, salience = 0.5, type = 'disclosure' } = {}) => ({
  id,
  summary,
  ts: new Date(Date.now() - days * DAY),
  type,
  valence: v,
  salience,
});

test('稀疏编码：确定性、有界、位索引有序', () => {
  const first = sparseCode('你提到你养过一只叫小满的猫');
  const second = sparseCode('你提到你养过一只叫小满的猫');
  assert.deepEqual(Array.from(first), Array.from(second));
  assert.ok(first.length > 0 && first.length <= 48);
  for (let i = 1; i < first.length; i += 1) assert.ok(first[i] > first[i - 1]);
});

test('联想回忆：一句线索能唤起很久以前的事', () => {
  const index = new EngramIndex().loadFromEvents([
    event(1, '第一次见面，你说你怕吵，喜欢安静的地方', { days: 300 }),
    event(2, '你提到你养过一只叫小满的猫，后来走丢了', { days: 210 }),
    event(3, '今天有点累，不太想说话', { days: 3 }),
  ]);

  const result = index.recall('小满那只猫', { limit: 3 });
  assert.ok(result.results.length >= 1);
  assert.equal(result.top.summary, '你提到你养过一只叫小满的猫，后来走丢了');
  assert.ok(result.top.ageDays >= 200);
});

test('联想回忆：没有相关线索时不许编造', () => {
  const index = new EngramIndex().loadFromEvents([
    event(1, '你提到你养过一只叫小满的猫'),
    event(2, '周末你去爬山，说很久没这么放松'),
  ]);
  const result = index.recall('量子计算与半导体', { limit: 3 });
  assert.equal(result.results.length, 0);
  assert.equal(result.top, null);
});

test('情绪一致性：心情差时负性记忆优先浮上来', () => {
  const index = new EngramIndex().loadFromEvents([
    event(1, '你加班到很晚，但项目顺利，你说还挺有成就感', { v: 0.6, salience: 0.6 }),
    event(2, '你加班到很晚，被同事抢功，很憋屈', { v: -0.7, salience: 0.6 }),
  ]);

  const sad = index.recall('加班', { affect: { v: -0.7 }, limit: 2 });
  const glad = index.recall('加班', { affect: { v: 0.7 }, limit: 2 });

  assert.match(sad.top.summary, /抢功/);
  assert.match(glad.top.summary, /成就感/);
});

test('排除当前事件：不会把刚说的话当成旧记忆', () => {
  const index = new EngramIndex().loadFromEvents([
    event(1, '小满的猫走丢了', { days: 200 }),
    event(2, '小满的猫', { days: 0 }),
  ]);
  const result = index.recall('小满的猫', { excludeEventId: 2, limit: 2 });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].eventId, 1);
});

test('接入对话：旧事会浮进注入卡', () => {
  const cfg = loadConfig({ neuron: { enabled: false } });
  const engine = new Engine({ store: new Store(':memory:'), cfg, userId: 'engram' });

  engine.turn('我养过一只叫小满的猫');
  const trace = engine.turn('小满的猫还记得吗');

  assert.ok(trace.association.results.some((item) => item.summary.includes('养过一只叫小满的猫')));
  assert.match(trace.injection.text, /【联想】/);
});
