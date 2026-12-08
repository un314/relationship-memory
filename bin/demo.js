import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/evidence/store.js';
import { loadConfig, PROJECT_ROOT } from '../src/core/config.js';
import { Engine } from '../src/dialogue/turn.js';
import { assessDimension, decideRewrite, nextValue } from '../src/identity/self-model.js';

const DEMO_DB = path.join(PROJECT_ROOT, 'data', 'demo.db');
const DEMO_ARCHIVE = path.join(PROJECT_ROOT, 'data', 'demo-archive');

const SCRIPT = [
  {
    at: '2026-10-01T20:00:00+08:00',
    text: '今天工作特别累，不过跟你聊完舒服一点了，谢谢你',
  },
  {
    at: '2026-10-01T20:05:00+08:00',
    text: '其实我小时候挺怕被人评价的，明天的答辩让我更焦虑',
  },
  {
    at: '2026-10-01T20:10:00+08:00',
    text: '你刚才那句话真让我火大，我不想跟你说话了',
  },
  {
    at: '2026-10-01T20:12:00+08:00',
    text: '对不起，我不该冲你发火',
  },
  {
    at: '2026-10-01T20:15:00+08:00',
    text: '因为我今天被老板骂了，当时心里特别憋屈，就迁怒你了',
  },
  {
    at: '2026-10-02T09:00:00+08:00',
    text: '我今天升职了，特别开心！',
  },
  {
    at: '2026-10-02T09:30:00+08:00',
    text: '今天心情不错，谢谢你陪我聊这些',
  },
  {
    at: '2026-10-03T19:00:00+08:00',
    text: '其实我小时候挺怕被人评价的，明天的答辩让我更焦虑，你还记得吗',
  },
  {
    at: '2026-10-04T21:00:00+08:00',
    text: '今天还行，就是有点累',
  },
];

function fmtTime(value) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));
}

function fmtNum(x) {
  return Number(x).toFixed(2);
}

export function renderTrace(trace, log = console.log) {
  log(`\n[轮次 ${String(trace.turn).padStart(2, '0')}] ${fmtTime(trace.at)}  用户：${trace.text}`);
  log(`  ASM    ${trace.asmText}`);

  if (trace.event) {
    log(`  事件   [${trace.event.type}] salience=${fmtNum(trace.event.salience)} `
      + `v=${fmtNum(trace.event.valence)} a=${fmtNum(trace.event.arousal)} `
      + `观测=${JSON.stringify(trace.event.obs ?? {})}`);
  } else {
    log('  事件   （未达写入阈值，仅 L0 丢弃级）');
  }

  for (const update of trace.impressions) {
    const tag = update.reason ?? 'no-rewrite';
    if (update.reason === 'init' || update.applied) {
      log(`  PM     ${update.dimension}: ${tag}`
        + (update.value != null ? ` → ${fmtNum(update.value)}` : '')
        + (update.confidence != null ? ` (c=${fmtNum(update.confidence)}, w=${fmtNum(update.weight)})` : ''));
    } else {
      log(`  PM     ${update.dimension}: 不重写（${update.blocked ?? '未达触发条件'}）`);
    }
  }

  log(`  RM     ${trace.relationText}`);
  log(`  修复   ${trace.repair.before} → ${trace.repair.after}`
    + (trace.repair.reset
      ? `（归因质量 ${trace.repair.quality}，已复位；情感中性化事件 ${trace.repair.neutralized.length} 条）`
      : (trace.repair.changed ? '' : '（未变化）')));

  if (trace.retrieval.triggered) {
    const hit = trace.retrieval.results[0];
    log(`  检索   命中 #${hit.eventId}「${hit.summary}」priority=${hit.priority}`);
  } else {
    log(`  检索   未触发（${trace.retrieval.reason}${trace.retrieval.remaining ? `，配额剩 ${trace.retrieval.remaining} 轮` : ''}）`);
  }

  log(`  注入   ${trace.injection.tokens}/${trace.injection.budget} tokens（常量预算）`);
  log(`  AI     ${trace.response}`);
}

function makeObservation({ id, x, now, ageDays, salience }) {
  return {
    eventId: id,
    x,
    isCounter: false,
    event: {
      id,
      ts: new Date(new Date(now).getTime() - ageDays * 86_400_000).toISOString(),
      type: 'casual',
      valence: -0.6,
      arousal: 0.8,
      salience,
      reliability: 1,
      archived: false,
    },
  };
}

function printSustainedWeekEvidence(cfg, log) {
  const now = new Date('2026-11-01T12:00:00+08:00');
  const priorValue = 0.7;

  const consistent = Array.from({ length: 7 }, (_, i) => makeObservation({
    id: i + 1,
    x: 0.2,
    now,
    ageDays: 7 - i,
    salience: i === 6 ? 0.2 : 0.9,
  }));

  const single = assessDimension({
    dimension: 'emotional_stability',
    observations: [consistent[6]],
    now,
    cfg,
    priorValue,
  });

  const week = assessDimension({
    dimension: 'emotional_stability',
    observations: consistent,
    now,
    cfg,
    priorValue,
  });

  const impression = {
    value: priorValue,
    confidence: 0.7,
    weight: 0.6,
    lastRewrite: new Date(new Date(now).getTime() - 10 * 86_400_000).toISOString(),
    auditDenied: false,
  };
  const decision = decideRewrite({
    impression,
    newEvents: [consistent[6].event],
    now,
    cfg,
    stats: week,
  });
  const next = nextValue({
    reason: decision.reason,
    priorValue,
    observedMean: week.value,
    alpha: cfg.pm.meanMixAlpha,
  });

  const contradictory = Array.from({ length: 7 }, (_, i) => makeObservation({
    id: 100 + i,
    x: i % 2 === 0 ? 0 : 1,
    now,
    ageDays: 7 - i,
    salience: 0.9,
  }));
  const mixed = assessDimension({
    dimension: 'emotional_stability',
    observations: contradictory,
    now,
    cfg,
    priorValue: 0.7,
  });

  log(`\n${'-'.repeat(78)}`);
  log('附录：单日不定人格，持续一周才改写（对应 §8.9 推演）');
  log(`${'-'.repeat(78)}`);
  log(`  单条事件：W=${single.W.toFixed(2)}，c=${single.confidence.toFixed(2)}（受 c_low=${cfg.pm.cLow} 上限约束）`);
  log(`  连续 7 条一致事件：W=${week.W.toFixed(2)}，c=${week.confidence.toFixed(2)}`
    + `，Δμ=${Math.abs(week.value - priorValue).toFixed(2)}`);
  log(`  触发 ${decision.reason}：μ ${priorValue.toFixed(2)} → ${next.toFixed(2)}（EWMA，不是跳变）`);
  log(`  7 条自相矛盾事件：W=${mixed.W.toFixed(2)}，c=${mixed.confidence.toFixed(2)} → 不形成任何人格结论`);
}

export function runDemo({ log = console.log } = {}) {
  fs.rmSync(DEMO_DB, { force: true });
  fs.rmSync(`${DEMO_DB}-wal`, { force: true });
  fs.rmSync(`${DEMO_DB}-shm`, { force: true });
  fs.rmSync(DEMO_ARCHIVE, { recursive: true, force: true });

  const cfg = loadConfig({
    storage: { dbPath: DEMO_DB, archiveDir: DEMO_ARCHIVE },
    retrieval: { quotaTurns: 4 },
  });
  const store = new Store(cfg.storage.dbPath);
  const engine = new Engine({ store, cfg, userId: 'demo-user' });

  engine.setDeclaredType('知己', new Date('2026-10-01T19:50:00+08:00'));

  log('='.repeat(78));
  log('情感记忆与关系状态系统 · 可运行演示');
  log('数据库：' + cfg.storage.dbPath);
  log('关系类型：由用户声明为「知己」（系统不推断关系类型）');
  log('='.repeat(78));

  let last = null;
  for (const item of SCRIPT) {
    last = engine.turn(item.text, { now: new Date(item.at) });
    renderTrace(last, log);
  }

  log(`\n${'-'.repeat(78)}`);
  log('三日核对（Calibration Loop）');
  log(`${'-'.repeat(78)}`);

  const openAudits = store.listAudits('demo-user', { onlyOpen: true });
  if (!openAudits.length) {
    log('本轮没有到期的核对条目。');
  } else {
    for (const audit of openAudits) {
      log(`  #${audit.id} ${audit.dimension}≈${fmtNum(audit.value_at_audit)} `
        + `(c=${fmtNum(audit.confidence_at_audit)}) → 请用户确认`);
    }
    const first = openAudits[0];
    const resolved = engine.auditResolve(first.id, 'confirm', {
      note: '演示：用户确认',
      now: new Date('2026-10-04T21:05:00+08:00'),
    });
    log(`  用户确认 #${first.id}：c ${fmtNum(resolved.prior.confidence)} → ${fmtNum(resolved.updated.confidence)}`);
  }

  log(`\n${'-'.repeat(78)}`);
  log('半年归档（衰减只降排序，不删数据）');
  log(`${'-'.repeat(78)}`);

  const before = store.listEvents('demo-user');
  const archived = engine.archive(new Date('2027-05-10T12:00:00+08:00'));
  const after = store.listEvents('demo-user');

  log(`  归档写入文件 ${archived.files.length} 个，标记归档事件 ${archived.archivedEvents} 条`);
  for (const file of archived.files) log(`    - ${path.relative(PROJECT_ROOT, file)}`);
  log(`  归档前事件数 ${before.length}，归档后仍可读取 ${after.length}（原文保留：${archived.keptOriginals}）`);
  log(`  抽样原始事件 #${after[0].id}：「${after[0].summary}」`);

  const status = engine.status(new Date('2027-05-10T12:05:00+08:00'));
  log(`\n${'-'.repeat(78)}`);
  log('最终状态');
  log(`${'-'.repeat(78)}`);
  log(`  轮次 ${status.stats.turns}｜事件 ${status.stats.events}｜印象 ${status.stats.impressions}｜核对记录 ${status.stats.audits}`);
  log(`  ASM    ${status.asmText}`);
  log(`  RM     ${status.relationText}`);
  log(`  修复   ${status.repairText}`);
  log('  印象：');
  for (const imp of status.impressions) {
    log(`    - ${imp.dimension}≈${fmtNum(imp.value)} c=${fmtNum(imp.confidence)} `
      + `w=${fmtNum(imp.weight)} status=${imp.status} 证据 ${imp.evidence.length} / 反例 ${imp.counter.length}`
      + (imp.revisionHistory.length ? ` 改写记录 ${imp.revisionHistory.length} 次` : ''));
  }
  log(`  常量注入（${status.injection.tokens}/${status.injection.budget} tokens）：`);
  for (const line of status.injection.text.split('\n')) log(`    ${line}`);

  printSustainedWeekEvidence(cfg, log);

  log('\n演示结束。运行 `node bin/cli.js chat` 可以开始真实交互。');
  store.close();
  return { cfg, status };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDemo();
}
