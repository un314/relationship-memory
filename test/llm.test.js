import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../src/evidence/store.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig } from '../src/core/config.js';
import {
  createLlmClient, resolveLlmConfig, parseJsonLoose,
} from '../src/expression/language.js';
import { normalizePerception } from '../src/appraisal/appraise.js';

function startMock(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
        const reply = handler({ headers: req.headers, body: parsed });
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.payload ?? {}));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function chatPayload(content) {
  return {
    id: 'mock',
    model: 'mock-1',
    choices: [{ message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
}

const EXTRACTION = {
  substantive: true,
  type: 'conflict',
  cues: {
    polarity: -0.7,
    intensity: 0.8,
    certainty: 0.8,
    agency: 'other',
    norm: 0.4,
    goal: 0.3,
  },
  summary: '对方表达持续不满',
  observations: { emotional_stability: 0.2, warmth: 0.9 },
  counter_of: ['emotional_stability'],
  uncertainty: '可能是反讽',
};

function makeCfg(port, llmExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmem-llm-'));
  const cfg = loadConfig({
    storage: {
      dbPath: path.join(dir, 'test.db'),
      archiveDir: path.join(dir, 'archive'),
    },
    llm: {
      provider: 'custom',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-1',
      apiKey: 'test-key',
      maxRetries: 0,
      timeoutMs: 3000,
      ...llmExtra,
    },
  });
  return { cfg, dir };
}

test('配置解析：缺少密钥时不就绪，但不报错', () => {
  const cfg = loadConfig({});
  const resolved = resolveLlmConfig(cfg, {});
  assert.equal(resolved.provider, 'deepseek');
  assert.equal(resolved.ready, false);
  assert.ok(resolved.missing.some((item) => item.startsWith('apiKey')));
  assert.equal(createLlmClient(cfg, { env: {} }), null);

  const ready = resolveLlmConfig(cfg, { DEEPSEEK_API_KEY: 'sk-test' });
  assert.equal(ready.ready, true);
  assert.equal(ready.apiKey, 'sk-test');
});

test('parseJsonLoose 容忍代码围栏与前后解释', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('结果如下：{"a":2} 完毕'), { a: 2 });
  assert.throws(() => parseJsonLoose('不是 JSON'), /无法解析/);
});

test('感知规范化：线索越界裁剪、维度白名单、反例只能是已有观测', () => {
  const { cfg } = makeCfg(1);
  const perception = normalizePerception({
    substantive: true,
    type: 'unknown-type',
    cues: {
      polarity: -3,
      intensity: 5,
      certainty: 9,
      agency: 'other',
      norm: 1.6,
      goal: 2,
    },
    confidence: 2,
    summary: '  摘要  ',
    observations: { warmth: 1.6, emotional_stability: 0.4, bogus: 0.9 },
    counter_of: ['emotional_stability', 'bogus'],
    uncertainty: '  可能误判  ',
  }, { text: '你每次都这样对我', cfg });

  assert.equal(perception.type, 'casual');
  assert.equal(perception.cues.polarity, -1);
  assert.equal(perception.cues.intensity, 1);
  assert.equal(perception.cues.certainty, 1);
  assert.ok(perception.cues.norm <= 1);
  assert.equal(perception.affect.confidence, 0.95);
  assert.ok(perception.affect.v <= 0, '负面线索推导出负效价');
  assert.ok(perception.appraisal.congruence <= -0.35);
  assert.equal(perception.obs.warmth, undefined, '负面事件不得抬高 warmth');
  assert.equal(perception.obs.bogus, undefined);
  assert.deepEqual(perception.counterDims, ['emotional_stability']);
  assert.equal(perception.uncertaintyNote, '可能误判');

  const positive = normalizePerception({
    substantive: true,
    type: 'casual',
    cues: { polarity: 0.6, intensity: 0.4, certainty: 0.7, agency: 'self' },
    confidence: 0.7,
    observations: { warmth: 1.6 },
  }, { text: '今天跟你聊得很开心', cfg });
  assert.equal(positive.obs.warmth, 1, '正向事件保留 warmth');
  assert.ok(positive.affect.v > 0);
});

test('LLM 感知接管事件类型，回复也由模型生成', async () => {
  let sawAuth = null;
  let sawJsonMode = false;
  const { server, port } = await startMock(({ headers, body }) => {
    sawAuth = headers.authorization;
    if (body?.response_format) sawJsonMode = true;
    const isExtraction = body?.messages?.[1]?.content?.includes('JSON 结构说明');
    return {
      payload: chatPayload(isExtraction ? JSON.stringify(EXTRACTION) : '我在听，你继续说。'),
    };
  });

  const { cfg } = makeCfg(port);
  const store = new Store(cfg.storage.dbPath);
  try {
    const llm = createLlmClient(cfg, { env: {} });
    assert.ok(llm, '客户端应就绪');
    const engine = new Engine({ store, cfg, userId: 'u1', llm });

    // 规则抽取器不会把这句判为 conflict，模型应改写结果。
    const trace = await engine.turnWithLlm('你每次都这样对我', {
      now: new Date('2026-10-01T12:00:00Z'),
    });

    assert.equal(sawAuth, 'Bearer test-key');
    assert.equal(sawJsonMode, true);
    assert.equal(trace.llm.extract, 'llm');
    assert.equal(trace.llm.reply, 'llm');
    assert.equal(trace.event.type, 'conflict');
    assert.equal(trace.event.obs.emotional_stability, 0.2);
    assert.deepEqual(trace.event.counterDims, ['emotional_stability']);
    assert.equal(trace.event.uncertaintyNote, '可能是反讽');
    assert.equal(trace.response, '我在听，你继续说。');
    assert.equal(trace.replyMode, 'llm');

    const turns = store.listTurns('u1');
    assert.equal(turns.filter((item) => item.role === 'assistant').length, 1);
  } finally {
    store.close();
    server.close();
  }
});

test('模型故障时回退规则抽取，对话不中断', async () => {
  const { server, port } = await startMock(() => ({ status: 500, payload: { error: 'boom' } }));
  const { cfg } = makeCfg(port);
  const store = new Store(cfg.storage.dbPath);
  try {
    const engine = new Engine({
      store,
      cfg,
      userId: 'u2',
      llm: createLlmClient(cfg, { env: {} }),
    });

    const trace = await engine.turnWithLlm('今天有点累，谢谢你陪我', {
      now: new Date('2026-10-01T12:00:00Z'),
    });

    assert.equal(trace.llm.extract, 'rules');
    assert.match(trace.llm.extractError, /HTTP 500/);
    assert.equal(trace.llm.reply, 'rules');
    assert.ok(trace.response);
    assert.equal(trace.event.type, 'casual');
  } finally {
    store.close();
    server.close();
  }
});

test('模型返回非 JSON 时回退，不污染事件', async () => {
  const { server, port } = await startMock(({ body }) => {
    const isExtraction = body?.messages?.[1]?.content?.includes('JSON 结构说明');
    return { payload: chatPayload(isExtraction ? '我觉得他很生气' : '嗯。') };
  });
  const { cfg } = makeCfg(port);
  const store = new Store(cfg.storage.dbPath);
  try {
    const engine = new Engine({
      store,
      cfg,
      userId: 'u3',
      llm: createLlmClient(cfg, { env: {} }),
    });
    const trace = await engine.turnWithLlm('我今天被骂了，很难过', {
      now: new Date('2026-10-01T12:00:00Z'),
    });

    assert.equal(trace.llm.extract, 'rules');
    assert.match(trace.llm.extractError, /JSON/);
    assert.equal(trace.event.type, 'casual');
    assert.equal(trace.event.valence < 0, true);
  } finally {
    store.close();
    server.close();
  }
});

test('无 LLM 客户端时 turnWithLlm 行为等同同步 turn', async () => {
  const { cfg } = makeCfg(1);
  const store = new Store(cfg.storage.dbPath);
  try {
    const engine = new Engine({ store, cfg, userId: 'u4' });
    const trace = await engine.turnWithLlm('你好呀', {
      now: new Date('2026-10-01T12:00:00Z'),
    });
    assert.equal(trace.llm, undefined);
    assert.equal(trace.perception.source, 'rules');
    assert.equal(trace.event, null, '寒暄不写入事件');
  } finally {
    store.close();
  }
});
