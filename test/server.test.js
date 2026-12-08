import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Store } from '../src/evidence/store.js';
import { loadConfig } from '../src/core/config.js';
import { createPanelServer } from '../src/panel/http.js';

async function withServer(fn) {
  const cfg = loadConfig();
  const store = new Store(':memory:');
  const server = createPanelServer({ store, cfg });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, { store, cfg });
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

function postJson(base, path, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('面板首页返回 HTML', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /情感记忆与关系状态系统/);
    assert.match(html, /可视化面板/);
  });
});

test('静态目录阻止路径越界', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/..%2fpackage.json`);
    assert.equal(response.status, 403);
  });
});

test('health 在无密钥时报告规则模式', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.llm.ready, false);
    assert.equal(data.llm.provider, 'deepseek');
  });
});

test('overview 返回四模型状态与注入卡', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/overview?user=panel-a`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.user.user_id, 'panel-a');
    assert.ok(data.relation);
    assert.equal(typeof data.relationText, 'string');
    assert.ok(data.injection);
    assert.equal(data.injection.budget > 0, true);
    assert.equal(data.config.thetaJump > 0, true);
    assert.ok(data.tiers);
    assert.ok(Array.isArray(data.openAudits));
  });
});

test('chat 写入一轮并生成事件', async () => {
  await withServer(async (base, { store }) => {
    const response = await postJson(base, '/api/chat', {
      user: 'panel-b',
      text: '今天有点累，不过谢谢你陪我',
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(typeof data.trace.response, 'string');
    assert.ok(data.trace.response.length > 0);
    assert.ok(data.trace.asm);
    assert.equal(data.trace.replyMode, 'rules');

    const events = await (await fetch(`${base}/api/events?user=panel-b`)).json();
    assert.equal(events.events.length, 1);
    assert.equal(events.counts.L0_hot, 1);
    assert.ok(events.events[0].intensity > 0);

    const stats = store.stats('panel-b');
    assert.equal(stats.turns, 1);
    assert.equal(stats.events, 1);
  });
});

test('declare 只接受白名单关系类型', async () => {
  await withServer(async (base) => {
    const bad = await postJson(base, '/api/declare', { user: 'panel-c', type: '恋人' });
    assert.equal(bad.status, 400);

    const ok = await postJson(base, '/api/declare', { user: 'panel-c', type: '知己' });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.relation.declaredType, '知己');

    const overview = await (await fetch(`${base}/api/overview?user=panel-c`)).json();
    assert.equal(overview.relation.declaredType, '知己');
  });
});

test('audit-resolve 修正画像值并关闭核对', async () => {
  await withServer(async (base, { store }) => {
    const now = new Date();
    store.ensureUser('panel-d', now);
    store.saveImpression({
      userId: 'panel-d',
      dimension: 'warmth',
      value: 0.5,
      confidence: 0.7,
      weight: 0.5,
      evidence: [],
      counter: [],
      status: 'active',
      unstable: false,
      auditDenied: false,
      lowAStreak: 0,
      lastUpdated: now,
      lastRewrite: now,
      revisionHistory: [],
    });
    const impression = store.getImpression('panel-d', 'warmth');
    const auditId = store.createAudit({
      userId: 'panel-d',
      impressionId: impression.id,
      dimension: 'warmth',
      valueAtAudit: 0.5,
      confidenceAtAudit: 0.7,
      createdAt: now,
    });

    const missing = await postJson(base, '/api/audit-resolve', {
      user: 'panel-d', id: auditId, result: 'correct',
    });
    assert.equal(missing.status, 400);

    const response = await postJson(base, '/api/audit-resolve', {
      user: 'panel-d', id: auditId, result: 'correct', value: 0.8,
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.updated.value, 0.8);
    assert.equal(store.getImpression('panel-d', 'warmth').value, 0.8);
    assert.equal(store.getAudit(auditId).result, 'correct');

    const audits = await (await fetch(`${base}/api/audits?user=panel-d`)).json();
    assert.equal(audits.open.length, 0);
  });
});

test('未知接口与非法请求体返回明确错误', async () => {
  await withServer(async (base) => {
    const missing = await fetch(`${base}/api/nope`);
    assert.equal(missing.status, 404);

    const broken = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(broken.status, 400);
  });
});

test('POST/GET /api/agents 创建与查询员工档案并校验必填项', async () => {
  await withServer(async (base) => {
    const missing = await postJson(base, '/api/agents', { agentId: 'hakimi' });
    assert.equal(missing.status, 400);

    const created = await postJson(base, '/api/agents', {
      agentId: 'hakimi',
      name: '哈基米',
      role: '总管',
      personaSummary: '负责总控协调与跨窗记忆交接',
      styleTraits: ['直接', '严谨'],
      sharedMeme: '别忘写交接单',
      growthNote: '学会了先查总导航再动手',
    });
    assert.equal(created.status, 201);
    const createdData = await created.json();
    assert.equal(createdData.agent.agentId, 'hakimi');
    assert.equal(createdData.agent.name, '哈基米');
    assert.equal(createdData.agent.role, '总管');
    assert.deepEqual(createdData.agent.styleTraits, ['直接', '严谨']);
    assert.deepEqual(createdData.agent.sharedMemes, ['别忘写交接单']);
    assert.equal(createdData.agent.growthNotes.length, 1);

    const listRes = await fetch(`${base}/api/agents`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.agents.length, 1);
    assert.equal(listData.agents[0].agentId, 'hakimi');
  });
});

test('?agent=hakimi 作用域的 /api/chat 与 /api/overview 与 default 完全隔离', async () => {
  await withServer(async (base) => {
    const chatRes = await postJson(base, '/api/chat', {
      user: 'boss',
      agent: 'hakimi',
      text: '今天项目上线很顺利，谢谢你一直盯着进度',
    });
    assert.equal(chatRes.status, 200);
    const chatData = await chatRes.json();
    assert.equal(chatData.agent, 'hakimi');

    const hakimiOverview = await (await fetch(`${base}/api/overview?user=boss&agent=hakimi`)).json();
    const defaultOverview = await (await fetch(`${base}/api/overview?user=boss`)).json();

    assert.equal(hakimiOverview.stats.turns, 1);
    assert.equal(hakimiOverview.stats.events, 1);
    assert.equal(defaultOverview.stats.turns, 0);
    assert.equal(defaultOverview.stats.events, 0);
  });
});

test('POST/GET /api/work-memories 支持按 kind 过滤与 q 全文检索', async () => {
  await withServer(async (base) => {
    const bad = await postJson(base, '/api/work-memories', {
      agent: 'hakimi',
      kind: 'invalid_kind',
      title: '坏类型',
      content: '不应写入',
    });
    assert.equal(bad.status, 400);

    const navRes = await postJson(base, '/api/work-memories', {
      agent: 'hakimi',
      user: 'boss',
      project: 'p1',
      kind: 'nav_index',
      title: '项目总导航',
      content: '入口在 src/panel/http.js，前端在 public/index.html',
      tags: ['导航', '入口'],
      importance: 0.9,
    });
    assert.equal(navRes.status, 201);
    const navData = await navRes.json();
    assert.equal(navData.memory.kind, 'nav_index');

    const pitfallRes = await postJson(base, '/api/work-memories', {
      agent: 'hakimi',
      user: 'boss',
      project: 'p1',
      kind: 'pitfall',
      title: 'PowerShell 踩坑',
      content: 'Windows 上直接用 node --test，避免 npm.ps1 策略拦截',
      tags: ['powershell'],
      importance: 0.8,
    });
    assert.equal(pitfallRes.status, 201);

    const byKind = await (await fetch(`${base}/api/work-memories?agent=hakimi&user=boss&kind=nav_index`)).json();
    assert.equal(byKind.memories.length, 1);
    assert.equal(byKind.memories[0].title, '项目总导航');

    const byQuery = await (await fetch(`${base}/api/work-memories?agent=hakimi&user=boss&q=${encodeURIComponent('总导航')}`)).json();
    assert.equal(byQuery.memories.length, 1);
    assert.equal(byQuery.memories[0].kind, 'nav_index');
  });
});

test('POST/GET /api/handoffs 保存并读取最新交接单与历史', async () => {
  await withServer(async (base) => {
    const bad = await postJson(base, '/api/handoffs', {
      agent: 'hakimi',
      goal: '只有目标没有下一步',
    });
    assert.equal(bad.status, 400);

    const created = await postJson(base, '/api/handoffs', {
      agent: 'hakimi',
      user: 'boss',
      project: 'global',
      goal: '完成 Phase 3 多员工面板与工作记忆 UI',
      decisions: ['零第三方依赖', '保持向后兼容'],
      touchedFiles: ['src/panel/http.js', 'public/index.html'],
      nextStep: '运行全量测试并合并验收',
    });
    assert.equal(created.status, 201);
    const createdData = await created.json();
    assert.equal(createdData.handoff.status, 'open');

    const got = await (await fetch(`${base}/api/handoffs?agent=hakimi&user=boss&project=global`)).json();
    assert.equal(got.latest.goal, '完成 Phase 3 多员工面板与工作记忆 UI');
    assert.equal(got.latest.nextStep, '运行全量测试并合并验收');
    assert.equal(got.history.length, 1);
  });
});

test('GET /api/boot?agent=hakimi 组装员工启动卡与预算信息', async () => {
  await withServer(async (base) => {
    await postJson(base, '/api/agents', {
      agentId: 'hakimi',
      name: '哈基米',
      role: '总管',
      personaSummary: '稳健高效的技术总管',
      styleTraits: ['简洁', '结构化'],
    });
    await postJson(base, '/api/handoffs', {
      agent: 'hakimi',
      user: 'boss',
      project: 'global',
      goal: '推进多员工记忆面板',
      nextStep: '校验启动卡输出',
    });
    await postJson(base, '/api/work-memories', {
      agent: 'hakimi',
      user: 'boss',
      project: 'global',
      kind: 'nav_index',
      title: '核心模块导航',
      content: 'HTTP 服务位于 src/panel/http.js',
      importance: 0.95,
    });

    const res = await fetch(`${base}/api/boot?agent=hakimi&user=boss&project=global&budget=500`);
    assert.equal(res.status, 200);
    const packet = await res.json();
    assert.equal(packet.budget, 500);
    assert.ok(packet.tokens > 0 && packet.tokens <= 500);
    assert.equal(packet.agent.agentId, 'hakimi');
    assert.equal(packet.handoff.goal, '推进多员工记忆面板');
    assert.equal(packet.workMemories.length, 1);
    assert.match(packet.text, /哈基米/);
    assert.match(packet.text, /推进多员工记忆面板/);
    assert.match(packet.text, /核心模块导航/);
  });
});

test('GET /api/boot?tier=standard 与 /api/overview、/api/agents 返回 traits', async () => {
  await withServer(async (base, { store }) => {
    await postJson(base, '/api/agents', {
      agentId: 'hakimi',
      name: '哈基米',
      role: '主伙伴',
    });
    store.saveAgentTrait({
      agentId: 'hakimi',
      trait: '简洁直接',
      value: 0.78,
      confidence: 0.68,
      weight: 0.7,
    });

    const bootStd = await fetch(`${base}/api/boot?agent=hakimi&user=boss&tier=standard`);
    assert.equal(bootStd.status, 200);
    const stdPacket = await bootStd.json();
    assert.equal(stdPacket.resolvedTier, 'standard');
    assert.equal(stdPacket.budget, 1200);
    assert.match(stdPacket.text, /简洁直接/);

    const badTier = await fetch(`${base}/api/boot?agent=hakimi&user=boss&tier=invalid`);
    assert.equal(badTier.status, 400);

    const overview = await (await fetch(`${base}/api/overview?agent=hakimi&user=boss`)).json();
    assert.ok(Array.isArray(overview.traits));
    assert.equal(overview.traits.length, 1);
    assert.equal(overview.traits[0].trait, '简洁直接');

    const agentsRes = await (await fetch(`${base}/api/agents`)).json();
    assert.equal(agentsRes.agents.length, 1);
    assert.ok(Array.isArray(agentsRes.agents[0].traits));
    assert.equal(agentsRes.agents[0].traits[0].trait, '简洁直接');
  });
});
