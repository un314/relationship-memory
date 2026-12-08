import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';

const DAY = 86_400_000;
const cfg = loadConfig({ neuron: { enabled: false } });
const store = new Store(':memory:');
const userId = 'engram-demo';

const seeds = [
  { days: 300, type: 'disclosure', v: 0.2, a: 0.4, salience: 0.6, summary: '第一次见面，你说你怕吵，喜欢安静的地方' },
  { days: 210, type: 'disclosure', v: -0.4, a: 0.5, salience: 0.8, summary: '你提到你养过一只叫小满的猫，后来走丢了' },
  { days: 90, type: 'disclosure', v: 0.6, a: 0.5, salience: 0.7, summary: '你加班到很晚，但项目顺利，你说还挺有成就感' },
  { days: 60, type: 'conflict', v: -0.7, a: 0.8, salience: 0.9, summary: '你加班到很晚，被同事抢功，很憋屈' },
  { days: 20, type: 'disclosure', v: 0.7, a: 0.4, salience: 0.5, summary: '周末你去爬山，说很久没这么放松' },
  { days: 3, type: 'casual', v: -0.3, a: 0.4, salience: 0.4, summary: '今天有点累，不太想说话' },
];

const now = Date.now();
for (const seed of seeds) {
  store.addEvent({
    userId,
    ts: new Date(now - seed.days * DAY),
    type: seed.type,
    summary: seed.summary,
    valence: seed.v,
    arousal: seed.a,
    dominance: 0.5,
    salience: seed.salience,
    reliability: 1,
    repaired: false,
    wasNegative: seed.v < 0,
    evidence: null,
  });
}

const engine = new Engine({ store, cfg, userId });
const search = (cue) => {
  const result = engine.recall(cue, { limit: 3 });
  console.log(`线索「${cue}」：`);
  if (!result.results.length) {
    console.log('  （没有浮上来任何东西）');
  } else {
    for (const item of result.results) {
      console.log(`  [${item.ageDays} 天前] ${item.summary}  （激活 ${item.similarity}，评分 ${item.score}，${item.via}）`);
    }
  }
  console.log('');
};

console.log('=== 联想回忆：一句话唤起很久以前的事 ===\n');
search('小满那只猫');
search('抢功');
search('量子计算');

console.log('=== 情绪一致性：同一线索，不同心情 ===\n');
const index = engine.ensureEngrams();
for (const affect of [{ v: -0.6 }, { v: 0.6 }]) {
  const result = index.recall('加班', { affect, limit: 2 });
  const label = affect.v < 0 ? '心情差' : '心情好';
  console.log(`${label}时想起「加班」：`);
  for (const item of result.results) {
    console.log(`  ${item.summary}（激活 ${item.similarity}，评分 ${item.score}）`);
  }
  console.log('');
}
