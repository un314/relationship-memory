import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';

const DAY = 86_400_000;
const cfg = loadConfig({ neuron: { enabled: false }, consolidation: { maxEventsPerRun: 6 } });
const store = new Store(':memory:');
const userId = 'consolidate-demo';

const seeds = [
  { days: 6, hours: 10, type: 'conflict', v: -0.8, a: 0.8, salience: 0.9, summary: '你加班到很晚，被同事抢功，很憋屈' },
  { days: 6, hours: 9.95, type: 'conflict', v: -0.7, a: 0.8, salience: 0.85, summary: '同事还把锅甩给你，你更气了' },
  { days: 6, hours: 9.9, type: 'conflict', v: -0.85, a: 0.9, salience: 0.9, summary: '你说你当场没忍住，拍了桌子' },
  { days: 5, hours: 20, type: 'repair', v: 0.3, a: 0.4, salience: 0.7, summary: '你说对不起，后来解释那是个误会' },
  { days: 5, hours: 19.95, type: 'repair', v: 0.35, a: 0.4, salience: 0.7, summary: '你也道歉，说当时说话太冲了' },
  { days: 4, hours: 12, type: 'disclosure', v: 0.2, a: 0.4, salience: 0.6, summary: '第一次见面，你说你怕吵，喜欢安静的地方' },
  { days: 3, hours: 8, type: 'disclosure', v: -0.4, a: 0.5, salience: 0.8, summary: '你提到你养过一只叫小满的猫，后来走丢了' },
  { days: 2, hours: 21, type: 'casual', v: -0.2, a: 0.3, salience: 0.3, summary: '今天有点累，不太想说话' },
  { days: 1, hours: 15, type: 'disclosure', v: 0.7, a: 0.4, salience: 0.5, summary: '周末你去爬山，说很久没这么放松' },
  { days: 1, hours: 14.95, type: 'disclosure', v: 0.6, a: 0.4, salience: 0.5, summary: '你说最近睡得好一些，精神也回来了' },
  { days: 0, hours: 6, type: 'casual', v: -0.3, a: 0.4, salience: 0.4, summary: '今天开会太多，脑子有点乱' },
];

const now = new Date();
for (const seed of seeds) {
  const ts = new Date(now.getTime() - seed.days * DAY - seed.hours * 3_600_000);
  store.addEvent({
    userId,
    ts,
    type: seed.type,
    summary: seed.summary,
    valence: seed.v,
    arousal: seed.a,
    dominance: 0.5,
    salience: seed.salience,
    reliability: 1,
    repaired: seed.type === 'repair',
    wasNegative: seed.v < 0,
  });
}

const engine = new Engine({ store, cfg, userId });
const before = store.listEvents(userId).length;

console.log('=== 巩固前 ===\n');
for (const cue of ['抢功', '小满的猫']) {
  const result = engine.recall(cue, { limit: 2 });
  console.log(`线索「${cue}」：${result.results.map((item) => `${item.summary}（评分 ${item.score}）`).join('｜') || '（没有浮上来）'}`);
}

console.log('\n=== 执行重放—巩固 ===\n');
const report = engine.consolidate({ force: true, trigger: 'demo' });
console.log(`债务 ${report.debt}｜事件 ${report.eventsIn} 条｜去重后 ${report.deduped} 条｜episode ${report.episodes.length} 个｜重放 ${report.replayed} 条`);
console.log(`强度：抬升 ${report.strengthGained} 条，衰减 ${report.strengthDecayed} 条\n`);

for (const episode of report.episodes) {
  console.log(`[${episode.dominantType}｜重要度 ${episode.importance}｜${episode.eventCount} 条事件]`);
  console.log(episode.summary.split('\n').map((line) => `  ${line}`).join('\n'));
  console.log('');
}

console.log('=== 巩固后 ===\n');
for (const cue of ['抢功', '小满的猫']) {
  const result = engine.recall(cue, { limit: 2 });
  console.log(`线索「${cue}」：${result.results.map((item) => `${item.summary}（评分 ${item.score}）`).join('｜') || '（没有浮上来）'}`);
}

console.log(`\n原文条数：巩固前 ${before}，巩固后 ${store.listEvents(userId).length}（一条不删）`);
