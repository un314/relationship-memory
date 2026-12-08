import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  Store,
  Engine,
  loadConfig,
  resolveScopeUserId,
  saveWorkMemory,
  searchWorkMemories,
  listWorkMemories,
  saveHandoff,
  getLatestHandoff,
  listHandoffs,
  buildBootPacket,
  tokenEstimate,
} from '../src/index.js';

const CLI_PATH = path.resolve(import.meta.dirname, '..', 'bin', 'cli.js');

function makeTempDb(prefix = 'wm-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(dir, 'test.db');
  return {
    dir,
    dbPath,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function runCli(args) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
  });
}

test('resolveScopeUserId 保持默认向后兼容并为多员工生成隔离命名空间', () => {
  assert.equal(resolveScopeUserId('u1'), 'u1');
  assert.equal(resolveScopeUserId('u1', undefined), 'u1');
  assert.equal(resolveScopeUserId('u1', null), 'u1');
  assert.equal(resolveScopeUserId('u1', ''), 'u1');
  assert.equal(resolveScopeUserId('u1', 'default'), 'u1');
  assert.equal(resolveScopeUserId('u1', 'alice'), 'agent:alice::u1');
  assert.equal(resolveScopeUserId('default', 'bob'), 'agent:bob::default');
});

test('多员工隔离：同一用户对不同员工的对话完全隔离 ASM/RM/修复态/事件', () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;

  const alice = new Engine({ store, cfg, userId: 'boss', agentId: 'alice' });
  const bob = new Engine({ store, cfg, userId: 'boss', agentId: 'bob' });

  alice.setDeclaredType('知己');
  bob.setDeclaredType('朋友');

  alice.turn('你闭嘴，太让人失望了，滚开！');
  bob.turn('今天项目顺利上线了，太开心了，谢谢你一直帮忙！');

  const aliceStatus = alice.status();
  const bobStatus = bob.status();

  assert.equal(aliceStatus.user.user_id, 'agent:alice::boss');
  assert.equal(bobStatus.user.user_id, 'agent:bob::boss');
  assert.equal(aliceStatus.relation.declaredType, '知己');
  assert.equal(bobStatus.relation.declaredType, '朋友');
  assert.equal(aliceStatus.stats.turns, 1);
  assert.equal(bobStatus.stats.turns, 1);
  assert.ok(aliceStatus.asm.v < bobStatus.asm.v, '冲突员工的效价应低于正向员工');
  assert.equal(aliceStatus.repair.state, 'low_response');
  assert.equal(bobStatus.repair.state, 'normal');

  // 默认命名空间仍为空，未受污染
  assert.equal(store.getUser('boss'), null);
  store.close();
});

test('agents 表：创建、部分更新保留历史字段、成长记录与共同梗', () => {
  const store = new Store(':memory:');

  const created = store.upsertAgent({
    agentId: 'hajimi',
    name: '哈基米助理',
    role: 'finance',
    personaSummary: '负责财务报销与项目交接',
    styleTraits: ['严谨', '利落'],
    boundaries: ['不代签审批'],
  });

  assert.equal(created.agentId, 'hajimi');
  assert.equal(created.name, '哈基米助理');
  assert.deepEqual(created.styleTraits, ['严谨', '利落']);

  const withMeme = store.addSharedMeme('hajimi', '报销单比猫还难抓');
  assert.deepEqual(withMeme.sharedMemes, ['报销单比猫还难抓']);
  // 重复添加不产生冗余
  const deduped = store.addSharedMeme('hajimi', '报销单比猫还难抓');
  assert.equal(deduped.sharedMemes.length, 1);

  const withGrowth = store.appendAgentGrowth('hajimi', '学会了自动核对发票税率');
  assert.equal(withGrowth.growthNotes.length, 1);
  assert.equal(withGrowth.growthNotes[0].note, '学会了自动核对发票税率');

  // 部分更新不应清空 sharedMemes 和 growthNotes
  const updated = store.upsertAgent({
    agentId: 'hajimi',
    name: '哈基米总管',
    personaSummary: '升级为全能总管',
  });
  assert.equal(updated.name, '哈基米总管');
  assert.equal(updated.role, 'finance');
  assert.deepEqual(updated.sharedMemes, ['报销单比猫还难抓']);
  assert.equal(updated.growthNotes.length, 1);

  assert.equal(store.listAgents().length, 1);
  assert.throws(() => store.appendAgentGrowth('missing', 'note'), /Agent not found/);
  store.close();
});

test('旧版 SQLite 数据库无损升级：保留原表数据并自动创建新表', () => {
  const tmp = makeTempDb('wm-upgrade-');
  try {
    const legacy = new DatabaseSync(tmp.dbPath);
    legacy.exec(`
      CREATE TABLE users (
        user_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        turns INTEGER NOT NULL DEFAULT 0,
        last_retrieval_turn INTEGER NOT NULL DEFAULT -999,
        last_audit_at TEXT
      );
      INSERT INTO users(user_id, created_at, turns) VALUES ('legacy_u', '2026-01-01T00:00:00.000Z', 5);
    `);
    legacy.close();

    const store = new Store(tmp.dbPath);
    const u = store.getUser('legacy_u');
    assert.equal(u.turns, 5);

    store.upsertAgent({ agentId: 'a1', name: '小一' });
    const mem = saveWorkMemory(store, {
      agentId: 'a1',
      kind: 'fact',
      title: '升级验证',
      content: '旧库升级后工作记忆可正常写入',
    });
    assert.equal(mem.id, 1);
    store.close();
  } finally {
    tmp.cleanup();
  }
});

test('工作记忆：类型校验、importance 裁剪、中英文及短词检索与项目隔离', () => {
  const store = new Store(':memory:');

  assert.throws(() => saveWorkMemory(store, {
    kind: 'invalid_kind',
    title: 'bad',
    content: 'bad',
  }), /Invalid work memory kind/);

  const m1 = saveWorkMemory(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'erp',
    kind: 'decision',
    title: '哈基米报销审批规则',
    content: '超过 500 元的报销需要主管二次确认，并附电子发票。',
    tags: ['财务', '哈基米'],
    importance: 1.8, // 应被裁剪为 1
  });
  assert.equal(m1.importance, 1);

  const m2 = saveWorkMemory(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'erp',
    kind: 'pitfall',
    title: 'SQLite FTS5 trigram pitfall',
    content: 'Short 2-char Chinese queries like 交接 need LIKE fallback alongside trigram.',
    tags: ['sqlite', 'search'],
    importance: -0.5, // 应被裁剪为 0
  });
  assert.equal(m2.importance, 0);

  saveWorkMemory(store, {
    agentId: 'bob',
    userId: 'boss',
    project: 'erp',
    kind: 'fact',
    title: '哈基米报销（Bob 专属）',
    content: 'Bob 自己的报销记录',
  });

  // 3字中文 FTS5 trigram 命中
  const cn3 = searchWorkMemories(store, { agentId: 'alice', userId: 'boss', query: '哈基米' });
  assert.equal(cn3.length, 1);
  assert.equal(cn3[0].id, m1.id);

  // 2字中文 LIKE 回退命中
  const cn2a = searchWorkMemories(store, { agentId: 'alice', userId: 'boss', query: '报销' });
  assert.equal(cn2a.length, 1);
  assert.equal(cn2a[0].id, m1.id);

  const cn2b = searchWorkMemories(store, { agentId: 'alice', userId: 'boss', query: '交接' });
  assert.equal(cn2b.length, 1);
  assert.equal(cn2b[0].id, m2.id);

  // 英文命中
  const en = searchWorkMemories(store, { agentId: 'alice', userId: 'boss', query: 'SQLite trigram' });
  assert.equal(en.length, 1);
  assert.equal(en[0].id, m2.id);

  // 特殊字符不崩溃
  const special = searchWorkMemories(store, { agentId: 'alice', userId: 'boss', query: 'FTS5 (trigram) "test"' });
  assert.ok(Array.isArray(special));

  // agent 隔离：alice 搜不到 bob 的记录
  const bobHits = searchWorkMemories(store, { agentId: 'bob', userId: 'boss', query: '哈基米' });
  assert.equal(bobHits.length, 1);
  assert.notEqual(bobHits[0].id, m1.id);

  store.close();
});

test('工作记忆时序替代（supersedesId）：原子标记旧记录并支持 includeSuperseded', () => {
  const store = new Store(':memory:');

  const v1 = saveWorkMemory(store, {
    agentId: 'alice',
    project: 'api',
    kind: 'decision',
    title: '接口超时配置',
    content: '默认超时设置为 5 秒',
    importance: 0.8,
  });

  const v2 = saveWorkMemory(store, {
    agentId: 'alice',
    project: 'api',
    kind: 'decision',
    title: '接口超时配置',
    content: '默认超时调整为 15 秒以兼容慢查询',
    importance: 0.9,
    supersedesId: v1.id,
  });

  // 默认只返回 active
  const activeOnly = searchWorkMemories(store, { agentId: 'alice', project: 'api', query: '超时' });
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0].id, v2.id);
  assert.equal(activeOnly[0].status, 'active');

  // includeSuperseded 返回两条，旧记录被标记为 superseded 且指向 v2
  const all = searchWorkMemories(store, {
    agentId: 'alice',
    project: 'api',
    query: '超时',
    includeSuperseded: true,
  });
  assert.equal(all.length, 2);
  const oldItem = all.find((x) => x.id === v1.id);
  assert.equal(oldItem.status, 'superseded');
  assert.equal(oldItem.supersededBy, v2.id);
  assert.equal(all[0].id, v2.id, '新 active 记录应排在 superseded 记录之前');

  // 不存在的 supersedesId 应报错并回滚
  assert.throws(() => saveWorkMemory(store, {
    agentId: 'alice',
    project: 'api',
    kind: 'decision',
    title: '失败测试',
    content: '不应写入',
    supersedesId: 99999,
  }), /Cannot supersede/);
  assert.equal(listWorkMemories(store, { agentId: 'alice', project: 'api', includeSuperseded: true }).length, 2);

  store.close();
});

test('交接生命周期：保存新交接关闭旧 open 交接但不删除，且按项目隔离', () => {
  const store = new Store(':memory:');

  const h1 = saveHandoff(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'alpha',
    goal: '完成 Phase 1 schema',
    completed: ['设计 agents 表'],
    decisions: ['零第三方依赖'],
    touchedFiles: ['src/evidence/store.js'],
    openIssues: ['还需补测试'],
    nextStep: '实现 work_memories 检索',
  });

  const hOtherProject = saveHandoff(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'beta',
    goal: '维护 beta 项目',
    nextStep: '检查日志',
  });

  const h2 = saveHandoff(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'alpha',
    goal: '完成 Phase 1 全套交付',
    completed: ['schema', 'ledger', 'handoff'],
    decisions: ['FTS5 trigram + LIKE 回退'],
    touchedFiles: ['src/memory/work/ledger.js', 'src/memory/work/handoff.js'],
    openIssues: [],
    nextStep: '跑全量 node --test',
  });

  const latestAlpha = getLatestHandoff(store, { agentId: 'alice', userId: 'boss', project: 'alpha' });
  assert.equal(latestAlpha.id, h2.id);
  assert.equal(latestAlpha.status, 'open');

  // beta 项目的 open 交接未被误关
  const latestBeta = getLatestHandoff(store, { agentId: 'alice', userId: 'boss', project: 'beta' });
  assert.equal(latestBeta.id, hOtherProject.id);
  assert.equal(latestBeta.status, 'open');

  // alpha 的旧交接 h1 变为 closed 但仍然保留（不删除）
  const alphaHistory = listHandoffs(store, { agentId: 'alice', userId: 'boss', project: 'alpha' });
  assert.equal(alphaHistory.length, 2);
  const oldH1 = alphaHistory.find((h) => h.id === h1.id);
  assert.equal(oldH1.status, 'closed');

  store.close();
});

test('buildBootPacket：整合人设/关系/交接/工作记忆并严格遵守 tokenBudget', () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;

  store.upsertAgent({
    agentId: 'alice',
    name: '爱丽丝',
    role: 'staff-engineer',
    personaSummary: '资深架构师，专注零依赖可靠性工程',
    styleTraits: ['直接', '严谨', '先查后改'],
    boundaries: ['不引入第三方依赖'],
  });
  store.addSharedMeme('alice', '零依赖才是真浪漫');

  const engine = new Engine({ store, cfg, userId: 'boss', agentId: 'alice' });
  engine.setDeclaredType('知己');
  engine.turn('今天重构非常顺利，测试全绿，心情特别好！');

  saveHandoff(store, {
    agentId: 'alice',
    userId: 'boss',
    project: 'core',
    goal: '升级情感记忆系统至多员工工作记忆架构',
    decisions: ['采用 FTS5 trigram + LIKE 双轨检索', '严格向后兼容旧 DB'],
    touchedFiles: ['src/evidence/store.js', 'src/memory/work/ledger.js'],
    openIssues: ['待验收 CLI 命令'],
    nextStep: '执行 CLI 冒烟测试并提交总结',
  });

  for (let i = 1; i <= 8; i += 1) {
    saveWorkMemory(store, {
      agentId: 'alice',
      userId: 'boss',
      project: 'core',
      kind: 'decision',
      title: `架构决策 #${i}`,
      content: `这是第 ${i} 条非常重要的长期工作记忆，用于验证启动卡的预算裁剪能力与排序逻辑。`.repeat(2),
      importance: i / 10,
    });
  }

  const packet600 = buildBootPacket({
    store,
    cfg,
    agentId: 'alice',
    userId: 'boss',
    project: 'core',
    tokenBudget: 600,
  });
  assert.ok(packet600.tokens <= 600, `tokens (${packet600.tokens}) must be <= 600`);
  assert.equal(packet600.tokens, tokenEstimate(packet600.text, cfg.context.charsPerToken));
  assert.match(packet600.text, /爱丽丝/);
  assert.match(packet600.text, /知己/);
  assert.match(packet600.text, /上次交接/);
  assert.match(packet600.text, /工作记忆/);

  // 严格预算裁剪测试（200 tokens 和 60 tokens）
  for (const budget of [200, 60]) {
    const tight = buildBootPacket({
      store,
      cfg,
      agentId: 'alice',
      userId: 'boss',
      project: 'core',
      tokenBudget: budget,
    });
    assert.ok(
      tight.tokens <= budget,
      `tight budget ${budget} exceeded: got ${tight.tokens}`,
    );
    assert.ok(tight.text.length > 0);
  }

  store.close();
});

test('CLI 端到端：agent-create / agent-list / say --agent / remember / recall / handoff / boot', () => {
  const tmp = makeTempDb('wm-cli-');
  try {
    const dbArgs = ['--db', tmp.dbPath];

    const createdJson = runCli([
      'agent-create', 'xiaoai',
      '--name', '小艾',
      '--role', 'pm',
      '--persona', '负责项目排期与交接',
      '--style', '清晰,温和',
      '--meme', '周报不拖延',
      '--json',
      ...dbArgs,
    ]);
    const created = JSON.parse(createdJson);
    assert.equal(created.agentId, 'xiaoai');
    assert.deepEqual(created.styleTraits, ['清晰', '温和']);
    assert.deepEqual(created.sharedMemes, ['周报不拖延']);

    const list = JSON.parse(runCli(['agent-list', '--json', ...dbArgs]));
    assert.equal(list.length, 1);
    assert.equal(list[0].agentId, 'xiaoai');

    // --agent 作用域下的对话与状态
    runCli(['declare', '朋友', '--agent', 'xiaoai', '--user', 'u1', ...dbArgs]);
    runCli(['say', '今天排期很顺利，谢谢你！', '--agent', 'xiaoai', '--user', 'u1', '--no-llm', ...dbArgs]);
    const status = JSON.parse(runCli(['status', '--agent', 'xiaoai', '--user', 'u1', '--json', ...dbArgs]));
    assert.equal(status.user.user_id, 'agent:xiaoai::u1');
    assert.equal(status.relation.declaredType, '朋友');

    // remember + supersedes + recall (含中文与 --all)
    const r1 = JSON.parse(runCli([
      'remember', '报销流程',
      '--content', '旧版报销需要纸质单据',
      '--kind', 'decision',
      '--project', 'ops',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--tags', '财务,报销',
      '--json',
      ...dbArgs,
    ]));
    const r2 = JSON.parse(runCli([
      'remember', '报销流程',
      '--content', '新版哈基米报销全面电子化',
      '--kind', 'decision',
      '--project', 'ops',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--supersedes', String(r1.id),
      '--json',
      ...dbArgs,
    ]));

    const activeRecall = JSON.parse(runCli([
      'recall', '报销',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--project', 'ops',
      '--json',
      ...dbArgs,
    ]));
    assert.equal(activeRecall.length, 1);
    assert.equal(activeRecall[0].id, r2.id);

    const allRecall = JSON.parse(runCli([
      'recall', '报销',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--project', 'ops',
      '--all',
      '--json',
      ...dbArgs,
    ]));
    assert.equal(allRecall.length, 2);

    // handoff-save & handoff-show
    const savedHandoff = JSON.parse(runCli([
      'handoff-save',
      '--goal', '上线电子报销',
      '--next', '通知财务复核',
      '--project', 'ops',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--done', '完成表单;接入审批',
      '--decisions', '取消纸质单',
      '--files', 'src/memory/work/ledger.js',
      '--issues', '等待税务接口确认',
      '--json',
      ...dbArgs,
    ]));
    assert.equal(savedHandoff.status, 'open');

    const shownHandoff = JSON.parse(runCli([
      'handoff-show',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--project', 'ops',
      '--json',
      ...dbArgs,
    ]));
    assert.equal(shownHandoff.id, savedHandoff.id);
    assert.deepEqual(shownHandoff.completed, ['完成表单', '接入审批']);

    // boot
    const boot = JSON.parse(runCli([
      'boot',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--project', 'ops',
      '--budget', '400',
      '--json',
      ...dbArgs,
    ]));
    assert.ok(boot.tokens <= 400);
    assert.match(boot.text, /小艾/);
    assert.match(boot.text, /上线电子报销/);
    assert.match(boot.text, /新版哈基米报销全面电子化/);

    // boot --tier standard
    const bootStd = JSON.parse(runCli([
      'boot',
      '--agent', 'xiaoai',
      '--user', 'u1',
      '--project', 'ops',
      '--tier', 'standard',
      '--json',
      ...dbArgs,
    ]));
    assert.equal(bootStd.resolvedTier, 'standard');
    assert.equal(bootStd.budget, 1200);
    assert.ok(bootStd.tokens <= 1200);
  } finally {
    tmp.cleanup();
  }
});

test('buildBootPacket：弹性 3 档 tier（auto/compact/standard/deep）、距上次互动时长与自然演化特质', () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;

  store.upsertAgent({
    agentId: 'hakimi',
    name: '哈基米',
    role: '主伙伴',
    personaSummary: '',
    styleTraits: [],
  });
  store.saveAgentTrait({
    agentId: 'hakimi',
    trait: '直接务实',
    value: 0.82,
    confidence: 0.72,
    weight: 0.8,
  });
  store.saveAgentTrait({
    agentId: 'hakimi',
    trait: '未成熟特质',
    value: 0.4,
    confidence: 0.3,
    weight: 0.3,
  });

  const t0 = new Date('2026-06-01T08:00:00.000Z');
  const engine = new Engine({ store, cfg, userId: 'boss', agentId: 'hakimi' });
  engine.turn('今天任务推进得很顺利，辛苦了！', { now: t0 });

  // 1) 无复杂交接时 auto → compact (600)
  const t5h = new Date('2026-06-01T13:30:00.000Z');
  const autoCompact = buildBootPacket({
    store,
    cfg,
    agentId: 'hakimi',
    userId: 'boss',
    project: 'p1',
    tier: 'auto',
    now: t5h,
  });
  assert.equal(autoCompact.resolvedTier, 'compact');
  assert.equal(autoCompact.budget, 600);
  assert.match(autoCompact.text, /距上次互动 5 小时/);
  assert.match(autoCompact.text, /演化特质：直接务实\(0\.82\)/);
  assert.doesNotMatch(autoCompact.text, /未成熟特质/);

  // 2) 有复杂交接（>3 touchedFiles）时 auto → standard (1200)，且展示跨天时长
  saveHandoff(store, {
    agentId: 'hakimi',
    userId: 'boss',
    project: 'p1',
    goal: '完成大规模架构升级',
    touchedFiles: ['a.js', 'b.js', 'c.js', 'd.js'],
    decisions: ['零第三方依赖'],
    openIssues: [],
    nextStep: '执行回归测试',
    now: t0,
  });
  const t3d = new Date('2026-06-04T09:00:00.000Z');
  const autoStandard = buildBootPacket({
    store,
    cfg,
    agentId: 'hakimi',
    userId: 'boss',
    project: 'p1',
    tier: 'auto',
    now: t3d,
  });
  assert.equal(autoStandard.resolvedTier, 'standard');
  assert.equal(autoStandard.budget, 1200);
  assert.match(autoStandard.text, /距上次互动 3 天/);

  // 3) 显式指定 compact / standard / deep 与显式 tokenBudget 覆盖
  const deep = buildBootPacket({
    store,
    cfg,
    agentId: 'hakimi',
    userId: 'boss',
    project: 'p1',
    tier: 'deep',
    now: t3d,
  });
  assert.equal(deep.resolvedTier, 'deep');
  assert.equal(deep.budget, 2000);
  assert.ok(deep.tokens <= 2000);

  const override = buildBootPacket({
    store,
    cfg,
    agentId: 'hakimi',
    userId: 'boss',
    project: 'p1',
    tier: 'deep',
    tokenBudget: 350,
    now: t3d,
  });
  assert.equal(override.resolvedTier, 'deep');
  assert.equal(override.budget, 350);
  assert.ok(override.tokens <= 350);

  store.close();
});

test('CLI export / import 端到端往返（明文与加密）', () => {
  const srcTmp = makeTempDb('wm-export-src-');
  const dstTmp = makeTempDb('wm-export-dst-');
  const encDstTmp = makeTempDb('wm-export-enc-dst-');
  try {
    runCli([
      'agent-create', 'hakimi',
      '--name', '哈基米',
      '--role', '主伙伴',
      '--db', srcTmp.dbPath,
    ]);
    runCli([
      'remember', '迁移验证',
      '--content', 'JSONL 导出与导入应保留所有工作记忆与员工档案',
      '--kind', 'fact',
      '--agent', 'hakimi',
      '--user', 'boss',
      '--project', 'backup',
      '--db', srcTmp.dbPath,
    ]);

    // 1. 明文导出 & 导入
    const plainFile = path.join(srcTmp.dir, 'backup.jsonl');
    const expPlain = JSON.parse(runCli([
      'export', '--out', plainFile, '--db', srcTmp.dbPath, '--json',
    ]));
    assert.equal(expPlain.encrypted, false);
    assert.ok(expPlain.totalRows >= 2);

    const impPlain = JSON.parse(runCli([
      'import', '--in', plainFile, '--db', dstTmp.dbPath, '--json',
    ]));
    assert.equal(impPlain.encrypted, false);
    assert.equal(impPlain.counts.agents, 1);
    assert.equal(impPlain.counts.work_memories, 1);

    const recalledPlain = JSON.parse(runCli([
      'recall', '迁移验证', '--agent', 'hakimi', '--user', 'boss', '--project', 'backup',
      '--db', dstTmp.dbPath, '--json',
    ]));
    assert.equal(recalledPlain.length, 1);
    assert.equal(recalledPlain[0].title, '迁移验证');

    // 2. 加密导出 & 导入
    const encFile = path.join(srcTmp.dir, 'backup.enc.jsonl');
    const expEnc = JSON.parse(runCli([
      'export', '--out', encFile, '--passphrase', 's3cr3t-pass', '--db', srcTmp.dbPath, '--json',
    ]));
    assert.equal(expEnc.encrypted, true);

    const impEnc = JSON.parse(runCli([
      'import', '--in', encFile, '--passphrase', 's3cr3t-pass', '--db', encDstTmp.dbPath, '--json',
    ]));
    assert.equal(impEnc.encrypted, true);
    assert.equal(impEnc.counts.work_memories, 1);

    const agentsEnc = JSON.parse(runCli(['agent-list', '--db', encDstTmp.dbPath, '--json']));
    assert.equal(agentsEnc.length, 1);
    assert.equal(agentsEnc[0].agentId, 'hakimi');
  } finally {
    srcTmp.cleanup();
    dstTmp.cleanup();
    encDstTmp.cleanup();
  }
});
