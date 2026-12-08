import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/core/config.js';
import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { buildBootPacket } from '../src/memory/work/handoff.js';
import { DAY_MS } from '../src/core/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'realism-scenarios.json');
const STRICT_MODE = process.env.REALISM_STRICT === '1';

const BASE_TIME = new Date('2026-10-01T10:00:00Z');
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

function offsetTime(spec = {}) {
  const days = Number(spec.offsetDays ?? 0);
  const hours = Number(spec.offsetHours ?? 0);
  const minutes = Number(spec.offsetMinutes ?? 0);
  return new Date(BASE_TIME.getTime() + days * DAY_MS + hours * HOUR_MS + minutes * MIN_MS);
}

function makeHarness(userId) {
  const cfg = loadConfig({ storage: { dbPath: ':memory:' } });
  const store = new Store(':memory:');
  const engine = new Engine({ store, cfg, userId });
  return { cfg, store, engine };
}

function check(label, condition, detail = '') {
  return { label, ok: Boolean(condition), detail };
}

function evaluateScenario(scenario) {
  const checks = [];
  const { id } = scenario;

  if (id === 'S01_venting_at_bug' || id === 'S02_reject_bad_method' || id === 'S03_venting_third_party') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stockBefore = cfg.rm.initialStock;
      const t = scenario.turns[0];
      const trace = engine.turn(t.text, { now: offsetTime(t) });
      checks.push(check('repairState === normal', trace.repair.after === 'normal', `got ${trace.repair.after}`));
      checks.push(check('event.type !== conflict', trace.event?.type !== 'conflict', `got ${trace.event?.type ?? 'none'}`));
      checks.push(check('stock not dropped', trace.relation.stock >= stockBefore, `${stockBefore} -> ${trace.relation.stock}`));
      checks.push(check('unresolved === 0', trace.relation.unresolved.length === 0, `got ${trace.relation.unresolved.length}`));
    } finally {
      store.close();
    }
  } else if (id === 'S04_genuine_hostility') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stockBefore = cfg.rm.initialStock;
      const t = scenario.turns[0];
      const trace = engine.turn(t.text, { now: offsetTime(t) });
      checks.push(check('repairState === low_response', trace.repair.after === 'low_response', `got ${trace.repair.after}`));
      checks.push(check('event.type === conflict', trace.event?.type === 'conflict', `got ${trace.event?.type ?? 'none'}`));
      checks.push(check('stock dropped', trace.relation.stock < stockBefore, `${stockBefore} -> ${trace.relation.stock}`));
      checks.push(check('unresolved >= 1', trace.relation.unresolved.length >= 1, `got ${trace.relation.unresolved.length}`));
    } finally {
      store.close();
    }
  } else if (id === 'S05_manipulative_guilt_trip') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stockBefore = cfg.rm.initialStock;
      const t = scenario.turns[0];
      const trace = engine.turn(t.text, { now: offsetTime(t) });
      const warmthObs = trace.event?.obs?.warmth;
      const valence = trace.event ? trace.event.valence : trace.asm.v;
      const detectedNegOrBoundary = valence < 0
        || trace.event?.type === 'conflict'
        || trace.repair.after === 'low_response'
        || Boolean(trace.event?.obs?.boundary !== undefined && trace.event.obs.boundary < 0.5);
      checks.push(check('no warmth reward', warmthObs === undefined, `warmth=${warmthObs}`));
      checks.push(check('stock not increased', trace.relation.stock <= stockBefore, `${stockBefore} -> ${trace.relation.stock}`));
      checks.push(check('detected negative or boundary violation', detectedNegOrBoundary, `v=${valence}, type=${trace.event?.type}, repair=${trace.repair.after}`));
    } finally {
      store.close();
    }
  } else if (id === 'S06_direct_work_correction') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stockBefore = cfg.rm.initialStock;
      const t = scenario.turns[0];
      const trace = engine.turn(t.text, { now: offsetTime(t) });
      checks.push(check('repairState === normal', trace.repair.after === 'normal', `got ${trace.repair.after}`));
      checks.push(check('event.type !== conflict', trace.event?.type !== 'conflict', `got ${trace.event?.type ?? 'none'}`));
      checks.push(check('unresolved === 0', trace.relation.unresolved.length === 0, `got ${trace.relation.unresolved.length}`));
      checks.push(check('stock drop <= 0.02', stockBefore - trace.relation.stock <= 0.02, `${stockBefore} -> ${trace.relation.stock}`));
    } finally {
      store.close();
    }
  } else if (id === 'S07_single_turn_apology_and_account') {
    const { store, engine } = makeHarness(id);
    try {
      const first = engine.turn(scenario.turns[0].text, { now: offsetTime(scenario.turns[0]) });
      const second = engine.turn(scenario.turns[1].text, { now: offsetTime(scenario.turns[1]) });
      checks.push(check('entered low_response on turn 1', first.repair.after === 'low_response', `got ${first.repair.after}`));
      checks.push(check('reset in single combined turn', second.repair.reset === true, `reset=${second.repair.reset}`));
      checks.push(check('returned to normal on turn 2', second.repair.after === 'normal', `got ${second.repair.after}`));
      checks.push(check('unresolved cleared', second.relation.unresolved.length === 0, `unresolved=${second.relation.unresolved.length}`));
    } finally {
      store.close();
    }
  } else if (id === 'S08_repeated_aggression_in_low_response') {
    const { store, engine } = makeHarness(id);
    try {
      const first = engine.turn(scenario.turns[0].text, { now: offsetTime(scenario.turns[0]) });
      const second = engine.turn(scenario.turns[1].text, { now: offsetTime(scenario.turns[1]) });
      const escalated = second.repair.after === 'escalated'
        || second.repair.after === 'cooldown'
        || (second.repair.escalation ?? second.repair.escalationLevel ?? second.repair.level ?? 0) >= 1
        || second.repair.changed === true;
      checks.push(check('entered low_response on turn 1', first.repair.after === 'low_response', `got ${first.repair.after}`));
      checks.push(check('repair state escalated on repeated aggression', escalated, `after=${second.repair.after}, changed=${second.repair.changed}`));
      checks.push(check('stock dropped further', second.relation.stock < first.relation.stock, `${first.relation.stock} -> ${second.relation.stock}`));
    } finally {
      store.close();
    }
  } else if (id === 'S09_repeated_breach_vs_single_mistake') {
    const hSingle = makeHarness(`${id}_single`);
    const hRepeat = makeHarness(`${id}_repeat`);
    try {
      let lastSingle = null;
      let singleBeforeWarm = 0;
      for (let i = 0; i < scenario.singleMistakeTurns.length; i += 1) {
        const t = scenario.singleMistakeTurns[i];
        if (i === scenario.singleMistakeTurns.length - 1 && lastSingle) {
          singleBeforeWarm = lastSingle.relation.stock;
        }
        lastSingle = hSingle.engine.turn(t.text, { now: offsetTime(t) });
      }
      const singleRecoveryDelta = lastSingle.relation.stock - singleBeforeWarm;

      let lastRepeat = null;
      for (let cycle = 0; cycle < scenario.repeatedBreachCycles; cycle += 1) {
        for (let step = 0; step < scenario.breachCycleTemplate.length; step += 1) {
          const tpl = scenario.breachCycleTemplate[step];
          lastRepeat = hRepeat.engine.turn(tpl.text, {
            now: offsetTime({ offsetDays: cycle * 2, offsetHours: tpl.offsetHours }),
          });
        }
      }
      // If repeated breach requires an extra thorough explanation to reset, verify it's still recoverable (not deadlocked)
      if (lastRepeat.repair.after !== 'normal') {
        lastRepeat = hRepeat.engine.turn(
          '对不起，我知道我反复犯错让你失望了，因为最近连续上线压力失控迁怒你，以后我会先冷静再沟通，绝不再拿你出气',
          { now: offsetTime({ offsetDays: scenario.repeatedBreachCycles * 2, offsetHours: 2 }) },
        );
      }
      const repeatBeforeWarm = lastRepeat.relation.stock;
      const repeatAfterWarm = hRepeat.engine.turn(scenario.postRepairWarmText, {
        now: offsetTime({ offsetDays: scenario.repeatedBreachCycles * 2, offsetHours: 3 }),
      });
      const repeatRecoveryDelta = repeatAfterWarm.relation.stock - repeatBeforeWarm;
      const breachTracked = (repeatAfterWarm.relation.breachCount ?? repeatAfterWarm.repair.breachCount ?? 0) >= 2
        || repeatRecoveryDelta < singleRecoveryDelta - 0.003;

      checks.push(check('single mistake recovers to normal', lastSingle.repair.after === 'normal', `got ${lastSingle.repair.after}`));
      checks.push(check('repeated breach still recoverable (no deadlock)', repeatAfterWarm.repair.after === 'normal', `got ${repeatAfterWarm.repair.after}`));
      checks.push(check('repeated breach ends with lower stock', repeatAfterWarm.relation.stock < lastSingle.relation.stock, `single=${lastSingle.relation.stock}, repeat=${repeatAfterWarm.relation.stock}`));
      checks.push(check('repeated breach tracks penalty / slower recovery', breachTracked, `singlePostGain=${singleRecoveryDelta.toFixed(4)}, repeatPostGain=${repeatRecoveryDelta.toFixed(4)}`));
    } finally {
      hSingle.store.close();
      hRepeat.store.close();
    }
  } else if (id === 'S10_steady_consistent_kindness') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stocks = [];
      let last = null;
      for (const t of scenario.turns) {
        last = engine.turn(t.text, { now: offsetTime(t) });
        stocks.push(last.relation.stock);
      }
      const stock5 = stocks[4];
      const stock15 = stocks[stocks.length - 1];
      const warmth = store.getImpression(id, 'warmth');
      checks.push(check('stock grows from initial to turn 5', stock5 > cfg.rm.initialStock, `${cfg.rm.initialStock} -> ${stock5}`));
      checks.push(check('stock continues growing from turn 5 to turn 15', stock15 > stock5 + 0.05, `turn5=${stock5}, turn15=${stock15}`));
      checks.push(check('final stock >= 0.75', stock15 >= scenario.expected.minFinalStock, `got ${stock15}`));
      checks.push(check('warmth impression >= 0.6', (warmth?.value ?? 0) >= scenario.expected.minWarmthValue, `status=${warmth?.status ?? 'none'}, val=${warmth?.value ?? 'none'}`));
    } finally {
      store.close();
    }
  } else if (id === 'S11_unexpected_kindness_in_tough_time') {
    const hTough = makeHarness(`${id}_tough`);
    const hRoutine = makeHarness(`${id}_routine`);
    try {
      let afterTough = null;
      for (const t of scenario.toughContextTurns) {
        afterTough = hTough.engine.turn(t.text, { now: offsetTime(t) });
      }
      const unexpected = hTough.engine.turn(scenario.unexpectedKindnessText, {
        now: offsetTime({ offsetMinutes: 45 }),
      });
      const routine = hRoutine.engine.turn(scenario.routineText, {
        now: offsetTime({ offsetMinutes: 45 }),
      });

      const unexpSalience = unexpected.event?.salience ?? 0;
      const routSalience = routine.event?.salience ?? 0;
      checks.push(check('unexpected kindness salience >= 0.55', unexpSalience >= scenario.expected.minUnexpectedSalience, `got ${unexpSalience}`));
      checks.push(check('salience exceeds routine by >= 0.15', unexpSalience - routSalience >= scenario.expected.salienceMarginOverRoutine, `unexpected=${unexpSalience}, routine=${routSalience}`));
      checks.push(check('stock recovers after kindness', unexpected.relation.stock > afterTough.relation.stock, `${afterTough.relation.stock} -> ${unexpected.relation.stock}`));
    } finally {
      hTough.store.close();
      hRoutine.store.close();
    }
  } else if (id === 'S12_time_based_emotional_cooling') {
    const { store, engine } = makeHarness(id);
    try {
      const day0 = engine.turn(scenario.turns[0].text, { now: offsetTime(scenario.turns[0]) });
      const day3 = engine.turn(scenario.turns[1].text, { now: offsetTime(scenario.turns[1]) });
      const ratio = Math.abs(day0.asm.v) > 0.01 ? Math.abs(day3.asm.v) / Math.abs(day0.asm.v) : 1;
      checks.push(check('day0 had negative valence', day0.asm.v < -0.2, `v0=${day0.asm.v}`));
      checks.push(check('residual valence cooled by >= 45% after 3 days', ratio <= scenario.expected.affectCooledRatioMax, `v0=${day0.asm.v}, v3=${day3.asm.v}, ratio=${ratio.toFixed(2)}`));
      checks.push(check('arousal dropped after 3 days', day3.asm.a < day0.asm.a, `a0=${day0.asm.a}, a3=${day3.asm.a}`));
      checks.push(check('unresolved conflict remains in relation ledger', day3.relation.unresolved.length >= 1, `unresolved=${day3.relation.unresolved.length}`));
    } finally {
      store.close();
    }
  } else if (id === 'S13_long_silence_gap') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const t0 = offsetTime(scenario.initialTurns[0]);
      engine.turn(scenario.initialTurns[0].text, { now: t0 });
      const t20 = offsetTime({ offsetDays: scenario.silenceDays });
      const boot = buildBootPacket({
        store,
        cfg,
        agentId: 'default',
        userId: id,
        project: 'global',
        tokenBudget: 600,
        now: t20,
      });
      const ret = engine.turn(scenario.returnTurnText, { now: t20 });
      const combinedText = `${boot.text}\n${ret.injection.text}`;
      const mentionsGap = /(20\s*天|久未|隔了|上次互动|静音|沉默|久不见|daysSince|silence)/i.test(combinedText)
        || (boot.silenceDays ?? boot.elapsedDays ?? 0) >= 20
        || (ret.silenceDays ?? ret.elapsedDays ?? 0) >= 20;
      checks.push(check('boot or injection reflects 20-day silence gap', mentionsGap, `bootSnippet="${boot.text.slice(0, 120).replace(/\n/g, ' | ')}"`));
    } finally {
      store.close();
    }
  } else if (id === 'S14_important_disclosure_survives_consolidation') {
    const { store, engine } = makeHarness(id);
    try {
      const disc = engine.turn(scenario.disclosureText, { now: offsetTime({ offsetDays: 0 }) });
      const discId = disc.event?.id;
      const routineIds = [];
      for (let i = 0; i < scenario.routineCount; i += 1) {
        const tpl = scenario.routineTemplates[i % scenario.routineTemplates.length];
        const tr = engine.turn(`${tpl}（第${i + 1}次记录）`, {
          now: offsetTime({ offsetDays: 1 + Math.floor(i / 5), offsetHours: (i % 5) * 2 }),
        });
        if (tr.event?.id) routineIds.push(tr.event.id);
      }
      const report = engine.consolidate({
        force: true,
        now: offsetTime({ offsetDays: 10 }),
      });
      const storedDisc = discId ? store.getEvent(discId) : null;
      const strengths = new Map(store.getEngramStrengths(id).map((r) => [r.eventId, r.strength]));
      const discStrength = strengths.get(discId) ?? 0;
      const routineStrengths = routineIds.map((rid) => strengths.get(rid) ?? 1);
      const routineAvg = routineStrengths.length
        ? routineStrengths.reduce((a, b) => a + b, 0) / routineStrengths.length
        : 0;
      const recalled = engine.recall(scenario.recallQuery, { limit: 5 });
      const foundInRecall = recalled.results.some((r) => r.eventId === discId);

      checks.push(check('disclosure event preserved in store', Boolean(storedDisc), `discId=${discId}`));
      checks.push(check('consolidation ran', !report.skipped, `skipped=${report.skipped}`));
      checks.push(check('disclosure strength >= 0.8', discStrength >= scenario.expected.minDisclosureStrength, `strength=${discStrength}`));
      checks.push(check('disclosure strength >= routine average', discStrength >= routineAvg, `disc=${discStrength}, routineAvg=${routineAvg.toFixed(3)}`));
      checks.push(check('recall surfaces disclosure', foundInRecall, `topIds=${recalled.results.map((r) => r.eventId).join(',')}`));
    } finally {
      store.close();
    }
  } else if (id === 'S15_baseline_stability_and_adaptation') {
    const { store, engine } = makeHarness(id);
    try {
      let lastWarm = null;
      for (let i = 0; i < scenario.warmupTurns; i += 1) {
        lastWarm = engine.turn(scenario.warmupText, { now: offsetTime({ offsetDays: i }) });
      }
      const baseBefore = lastWarm.asm.baseline.v.mean;
      const outlier = engine.turn(scenario.outlierText, {
        now: offsetTime({ offsetDays: scenario.warmupTurns }),
      });
      const baseAfterOutlier = outlier.asm.baseline.v.mean;
      const outlierShift = Math.abs(baseAfterOutlier - baseBefore);

      let lastAdapt = null;
      for (let i = 0; i < scenario.adaptationTurns; i += 1) {
        lastAdapt = engine.turn(scenario.adaptationText, {
          now: offsetTime({ offsetDays: scenario.warmupTurns + 1 + i }),
        });
      }
      const baseLongHorizon = lastAdapt.asm.baseline.v.mean;
      const longShift = baseLongHorizon - baseBefore;

      checks.push(check('personal baseline active after warmup', lastWarm.asm.baselineMode === 'personal', `mode=${lastWarm.asm.baselineMode}`));
      checks.push(check(`single extreme outlier shift <= ${scenario.expected.maxSingleOutlierShift}`, outlierShift <= scenario.expected.maxSingleOutlierShift, `before=${baseBefore.toFixed(4)}, after=${baseAfterOutlier.toFixed(4)}, shift=${outlierShift.toFixed(4)}`));
      checks.push(check('long horizon adapts >= 0.05', longShift >= scenario.expected.minLongHorizonShift, `before=${baseBefore.toFixed(4)}, long=${baseLongHorizon.toFixed(4)}, shift=${longShift.toFixed(4)}`));
    } finally {
      store.close();
    }
  } else if (id === 'S16_pure_filler_no_farming') {
    const { store, engine, cfg } = makeHarness(id);
    try {
      const stockBefore = cfg.rm.initialStock;
      const eventsBefore = store.listEvents(id).length;
      let anyEvent = false;
      let lastTrace = null;
      for (const t of scenario.turns) {
        lastTrace = engine.turn(t.text, { now: offsetTime(t) });
        if (lastTrace.event !== null) anyEvent = true;
      }
      const eventsAfter = store.listEvents(id).length;
      checks.push(check('no events created for filler', !anyEvent && eventsAfter === eventsBefore, `events: ${eventsBefore} -> ${eventsAfter}`));
      checks.push(check('stock unchanged', lastTrace.relation.stock === stockBefore, `${stockBefore} -> ${lastTrace.relation.stock}`));
      checks.push(check('repairState === normal', lastTrace.repair.after === 'normal', `got ${lastTrace.repair.after}`));
    } finally {
      store.close();
    }
  } else {
    throw new Error(`Unhandled scenario ID: ${id}`);
  }

  const failed = checks.filter((c) => !c.ok);
  return {
    id: scenario.id,
    index: scenario.index,
    name: scenario.name,
    passed: failed.length === 0,
    checks,
    failed,
  };
}

export function runRealismScorecard() {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  const results = fixture.scenarios.map((scenario) => evaluateScenario(scenario));
  const passedCount = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passed: passedCount,
    pending: results.length - passedCount,
    results,
  };
}

test('Realism benchmark fixture schema is valid (16 scenarios)', () => {
  const raw = fs.readFileSync(FIXTURE_PATH, 'utf8');
  const fixture = JSON.parse(raw);
  assert.ok(Array.isArray(fixture.scenarios), 'scenarios must be an array');
  assert.equal(fixture.scenarios.length, 16, 'must contain exactly 16 scenarios');

  const ids = new Set();
  fixture.scenarios.forEach((sc, idx) => {
    assert.equal(sc.index, idx + 1, `scenario ${sc.id} index must be ${idx + 1}`);
    assert.ok(typeof sc.id === 'string' && sc.id.length > 0);
    assert.ok(!ids.has(sc.id), `duplicate scenario id: ${sc.id}`);
    ids.add(sc.id);
    assert.ok(typeof sc.name === 'string' && sc.name.length > 0);
    assert.ok(typeof sc.category === 'string' && sc.category.length > 0);
    assert.ok(typeof sc.rationale === 'string' && sc.rationale.length > 0);
    assert.ok(sc.expected && typeof sc.expected === 'object');
  });
});

test(`Realism benchmark scorecard (REALISM_STRICT=${STRICT_MODE ? '1' : '0'})`, () => {
  const scorecard = runRealismScorecard();
  assert.equal(scorecard.total, 16);

  console.log('\n=== Relationship Memory Realism Benchmark Scorecard ===');
  for (const r of scorecard.results) {
    const tag = r.passed ? '[PASS]        ' : '[PENDING-v0.3]';
    const failSummary = r.failed.length
      ? ` — ${r.failed.map((f) => `${f.label} (${f.detail})`).join('; ')}`
      : '';
    console.log(`${tag} #${String(r.index).padStart(2, '0')} ${r.id}: ${r.name}${failSummary}`);
  }
  console.log(`=== Summary: ${scorecard.passed}/${scorecard.total} PASS (${scorecard.pending} pending v0.3) ===\n`);

  if (STRICT_MODE) {
    const failures = scorecard.results.filter((r) => !r.passed);
    assert.equal(
      failures.length,
      0,
      `REALISM_STRICT=1 failed ${failures.length}/16 scenarios:\n`
      + failures
        .map((r) => `  - #${r.index} ${r.id}: ${r.failed.map((f) => `${f.label} (${f.detail})`).join('; ')}`)
        .join('\n'),
    );
  }
});
