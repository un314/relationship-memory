import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { Store, loadConfig } from '../src/index.js';
import { createMcpHandler, startStdioServer } from '../src/mcp/server.js';

const MCP_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'mcp.js');

function makeTempDb(prefix = 'mcp-test-') {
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

function makeReq(id, method, params = {}) {
  return { jsonrpc: '2.0', id, method, params };
}

test('createMcpHandler: protocol handshake, notifications, ping, tools/list, and 6 tools flow', async () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;
  const handle = createMcpHandler({ store, cfg });

  try {
    // 1. initialize
    const initRes = await handle(makeReq(1, 'initialize', { protocolVersion: '2025-03-26' }));
    assert.equal(initRes.jsonrpc, '2.0');
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result.protocolVersion, '2025-03-26');
    assert.deepEqual(initRes.result.capabilities, { tools: {} });
    assert.deepEqual(initRes.result.serverInfo, { name: 'relationship-memory', version: '0.2.0' });

    // 2. notifications/initialized & generic notification -> null
    assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/progress', params: {} }), null);

    // 3. ping
    const pingRes = await handle(makeReq(2, 'ping'));
    assert.deepEqual(pingRes.result, {});

    // 4. tools/list
    const listRes = await handle(makeReq(3, 'tools/list'));
    const toolNames = listRes.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'employee_boot',
      'employee_manage',
      'memory_record',
      'memory_recall',
      'handoff_save',
      'sleep_consolidate',
    ]);
    for (const tool of listRes.result.tools) {
      assert.equal(tool.inputSchema.type, 'object');
      assert.ok(tool.description.length > 0);
    }

    // 5. employee_manage: upsert + add_meme + add_growth + list
    const upsertRes = await handle(makeReq(4, 'tools/call', {
      name: 'employee_manage',
      arguments: {
        action: 'upsert',
        agentId: 'hakimi',
        name: '哈基米',
        role: 'chief-of-staff',
        personaSummary: '负责日常记忆整理与跨会话交接',
        styleTraits: ['利落', '先查后改'],
        boundaries: ['不编造历史记忆'],
      },
    }));
    assert.equal(upsertRes.result.isError, undefined);
    assert.match(upsertRes.result.content[0].text, /hakimi/);

    const memeRes = await handle(makeReq(5, 'tools/call', {
      name: 'employee_manage',
      arguments: {
        action: 'add_meme',
        agentId: 'hakimi',
        text: '零依赖才是真浪漫',
      },
    }));
    assert.match(memeRes.result.content[0].text, /total=1/);

    const growthRes = await handle(makeReq(6, 'tools/call', {
      name: 'employee_manage',
      arguments: {
        action: 'add_growth',
        agentId: 'hakimi',
        text: '学会了通过 MCP 零依赖接入 IDE',
      },
    }));
    assert.match(growthRes.result.content[0].text, /total=1/);

    const agentsRes = await handle(makeReq(7, 'tools/call', {
      name: 'employee_manage',
      arguments: { action: 'list' },
    }));
    assert.match(agentsRes.result.content[0].text, /hakimi: 哈基米/);

    // Unregistered employee_boot returns boot card + hint listing registered agents
    const unregBoot = await handle(makeReq(8, 'tools/call', {
      name: 'employee_boot',
      arguments: { agentId: 'ghost', userId: 'boss', project: 'alpha' },
    }));
    assert.equal(unregBoot.result.isError, undefined);
    assert.match(unregBoot.result.content[0].text, /ghost/);
    assert.match(unregBoot.result.content[0].text, /Available: hakimi/);

    // 6. memory_record (mode: 'both') + supersedesId
    const rec1 = await handle(makeReq(9, 'tools/call', {
      name: 'memory_record',
      arguments: {
        mode: 'both',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        kind: 'decision',
        title: '报销审批规范',
        content: '超过 500 元需要电子发票和主管确认',
        tags: ['财务', '报销'],
        importance: 0.9,
        userText: '今天项目上线非常顺利，太开心了，谢谢你的帮忙！',
      },
    }));
    assert.equal(rec1.result.isError, undefined);
    assert.match(rec1.result.content[0].text, /Work memory #1/);
    assert.match(rec1.result.content[0].text, /Interaction turn #1/);

    const rec2 = await handle(makeReq(10, 'tools/call', {
      name: 'memory_record',
      arguments: {
        mode: 'work',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        kind: 'decision',
        title: '报销审批规范',
        content: '新版报销门槛提高到 1000 元，仍需电子发票',
        tags: ['财务', '报销'],
        importance: 0.95,
        supersedesId: 1,
      },
    }));
    assert.match(rec2.result.content[0].text, /superseded #1/);

    // 7. memory_recall (Chinese query, active vs includeSuperseded)
    const recallActive = await handle(makeReq(11, 'tools/call', {
      name: 'memory_recall',
      arguments: {
        query: '报销',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
      },
    }));
    assert.match(recallActive.result.content[0].text, /#2 \[decision\|active\]/);
    assert.doesNotMatch(recallActive.result.content[0].text, /#1 \[decision\|superseded/);

    const recallAll = await handle(makeReq(12, 'tools/call', {
      name: 'memory_recall',
      arguments: {
        query: '报销',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        includeSuperseded: true,
      },
    }));
    assert.match(recallAll.result.content[0].text, /#2 \[decision\|active\]/);
    assert.match(recallAll.result.content[0].text, /#1 \[decision\|superseded -> #2\]/);

    // 8. handoff_save
    const hoRes = await handle(makeReq(13, 'tools/call', {
      name: 'handoff_save',
      arguments: {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        goal: '完成 Phase 2 MCP Server',
        nextStep: '接入 Antigravity 客户端验证',
        completed: ['实现 src/mcp/server.js'],
        decisions: ['零第三方依赖 JSON-RPC 2.0'],
        touchedFiles: ['src/mcp/server.js', 'bin/mcp.js'],
      },
    }));
    assert.equal(hoRes.result.isError, undefined);
    assert.match(hoRes.result.content[0].text, /Handoff #1 saved/);

    // 9. employee_boot (registered agent with full context)
    const bootRes = await handle(makeReq(14, 'tools/call', {
      name: 'employee_boot',
      arguments: {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'alpha',
        tokenBudget: 600,
      },
    }));
    assert.equal(bootRes.result.isError, undefined);
    const bootText = bootRes.result.content[0].text;
    assert.match(bootText, /哈基米/);
    assert.match(bootText, /零依赖才是真浪漫/);
    assert.match(bootText, /完成 Phase 2 MCP Server/);
    assert.match(bootText, /新版报销门槛提高到 1000 元/);

    // 10. sleep_consolidate
    const consRes = await handle(makeReq(15, 'tools/call', {
      name: 'sleep_consolidate',
      arguments: {
        agentId: 'hakimi',
        userId: 'boss',
        force: true,
      },
    }));
    assert.equal(consRes.result.isError, undefined);
    assert.match(consRes.result.content[0].text, /Consolidation run #1|Consolidation skipped/);

    // 11. Error handling: invalid tool, missing required args, unknown JSON-RPC method
    const badTool = await handle(makeReq(16, 'tools/call', { name: 'no_such_tool', arguments: {} }));
    assert.equal(badTool.result.isError, true);
    assert.match(badTool.result.content[0].text, /Unknown tool/);

    const missingHandoff = await handle(makeReq(17, 'tools/call', {
      name: 'handoff_save',
      arguments: { goal: 'only goal' },
    }));
    assert.equal(missingHandoff.result.isError, true);
    assert.match(missingHandoff.result.content[0].text, /nextStep/);

    const missingUserText = await handle(makeReq(18, 'tools/call', {
      name: 'memory_record',
      arguments: { mode: 'interaction' },
    }));
    assert.equal(missingUserText.result.isError, true);
    assert.match(missingUserText.result.content[0].text, /userText/);

    const badMethod = await handle(makeReq(19, 'nonexistent/method'));
    assert.equal(badMethod.error.code, -32601);
  } finally {
    store.close();
  }
});

test('startStdioServer: handles partial chunks, empty lines, CRLF, and parse errors cleanly', async () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;

  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (c) => chunks.push(c.toString('utf8')));

  const server = startStdioServer({ store, cfg, input, output });

  try {
    const req1 = JSON.stringify(makeReq(1, 'ping'));
    // Split single JSON-RPC line across two chunks + empty lines + CRLF
    input.write('\n   \r\n');
    input.write(req1.slice(0, 10));
    input.write(`${req1.slice(10)}\r\n`);
    input.write('not-valid-json\n');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write(`${JSON.stringify(makeReq(2, 'initialize', {}))}\n`);
    input.end();

    await server.done;

    const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].id, 1);
    assert.deepEqual(lines[0].result, {});
    assert.equal(lines[1].error.code, -32700);
    assert.equal(lines[2].id, 2);
    assert.equal(lines[2].result.serverInfo.name, 'relationship-memory');
  } finally {
    server.close();
    store.close();
  }
});

test('E2E spawned node bin/mcp.js --db <tempDb> stdio JSON-RPC session', async () => {
  const tmp = makeTempDb('mcp-e2e-');

  try {
    // Spawn from os.tmpdir() to verify CWD independence
    const child = spawn(process.execPath, [MCP_BIN, '--db', tmp.dbPath], {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stderrChunks = [];
    child.stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));

    let stdoutBuf = '';
    const pendingWaiters = [];
    const received = [];

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).replace(/\r$/, '');
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (pendingWaiters.length) {
          pendingWaiters.shift()(msg);
        } else {
          received.push(msg);
        }
      }
    });

    function nextMessage() {
      if (received.length) return Promise.resolve(received.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for MCP response')), 10_000);
        pendingWaiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    }

    async function rpc(id, method, params = {}) {
      child.stdin.write(`${JSON.stringify(makeReq(id, method, params))}\n`);
      const res = await nextMessage();
      assert.equal(res.id, id);
      return res;
    }

    // 1. initialize
    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'relationship-memory');
    assert.equal(init.result.serverInfo.version, '0.2.0');

    // 2. notifications/initialized (no response expected)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    // 3. tools/list (verify 6 tools)
    const tools = await rpc(2, 'tools/list');
    assert.equal(tools.result.tools.length, 6);

    // 4. employee_manage: upsert + add_meme + list
    const up = await rpc(3, 'tools/call', {
      name: 'employee_manage',
      arguments: {
        action: 'upsert',
        agentId: 'hakimi',
        name: '哈基米',
        role: 'assistant',
        personaSummary: '全能项目搭档',
        styleTraits: ['简洁', '靠谱'],
      },
    });
    assert.equal(up.result.isError, undefined);

    const meme = await rpc(4, 'tools/call', {
      name: 'employee_manage',
      arguments: { action: 'add_meme', agentId: 'hakimi', text: '测试全绿才能下班' },
    });
    assert.equal(meme.result.isError, undefined);

    const list = await rpc(5, 'tools/call', {
      name: 'employee_manage',
      arguments: { action: 'list' },
    });
    assert.match(list.result.content[0].text, /hakimi: 哈基米/);

    // 5. memory_record (mode: 'both')
    const rec = await rpc(6, 'tools/call', {
      name: 'memory_record',
      arguments: {
        mode: 'both',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'mcp-proj',
        kind: 'decision',
        title: '数据库路径解析',
        content: '默认数据库路径必须基于项目根目录解析，避免受启动工作目录影响',
        tags: ['sqlite', '路径'],
        importance: 0.9,
        userText: '今天把 MCP 服务跑通了，非常感谢你的协作！',
      },
    });
    assert.equal(rec.result.isError, undefined);
    assert.match(rec.result.content[0].text, /Work memory #1/);
    assert.match(rec.result.content[0].text, /Interaction turn #1/);

    // 6. memory_recall (Chinese query)
    const recalled = await rpc(7, 'tools/call', {
      name: 'memory_recall',
      arguments: {
        query: '数据库路径',
        agentId: 'hakimi',
        userId: 'boss',
        project: 'mcp-proj',
      },
    });
    assert.equal(recalled.result.isError, undefined);
    assert.match(recalled.result.content[0].text, /默认数据库路径必须基于项目根目录解析/);

    // 7. handoff_save
    const ho = await rpc(8, 'tools/call', {
      name: 'handoff_save',
      arguments: {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'mcp-proj',
        goal: '验证零依赖 MCP 端到端链路',
        nextStep: '合并到主分支并通知主控',
        completed: ['stdio 握手', '6 工具联调'],
      },
    });
    assert.equal(ho.result.isError, undefined);
    assert.match(ho.result.content[0].text, /Handoff #1 saved/);

    // 8. employee_boot
    const boot = await rpc(9, 'tools/call', {
      name: 'employee_boot',
      arguments: {
        agentId: 'hakimi',
        userId: 'boss',
        project: 'mcp-proj',
        tokenBudget: 600,
      },
    });
    assert.equal(boot.result.isError, undefined);
    assert.match(boot.result.content[0].text, /哈基米/);
    assert.match(boot.result.content[0].text, /测试全绿才能下班/);
    assert.match(boot.result.content[0].text, /验证零依赖 MCP 端到端链路/);
    assert.match(boot.result.content[0].text, /数据库路径解析/);

    // 9. sleep_consolidate
    const cons = await rpc(10, 'tools/call', {
      name: 'sleep_consolidate',
      arguments: { agentId: 'hakimi', userId: 'boss', force: true },
    });
    assert.equal(cons.result.isError, undefined);
    assert.match(cons.result.content[0].text, /Consolidation/);

    // 10. Invalid tool & missing required args do not crash server
    const errTool = await rpc(11, 'tools/call', { name: 'unknown_xyz', arguments: {} });
    assert.equal(errTool.result.isError, true);
    assert.match(errTool.result.content[0].text, /Unknown tool/);

    const errArgs = await rpc(12, 'tools/call', { name: 'handoff_save', arguments: {} });
    assert.equal(errArgs.result.isError, true);
    assert.match(errArgs.result.content[0].text, /Missing required argument: goal/);

    // Server still alive after errors
    const finalPing = await rpc(13, 'ping');
    assert.deepEqual(finalPing.result, {});

    // Close stdin and verify clean exit
    const exitCode = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) => resolve(code));
      child.stdin.end();
    });
    assert.equal(exitCode, 0);
    assert.equal(stderrChunks.join(''), '');
    assert.equal(stdoutBuf.trim(), '');
  } finally {
    tmp.cleanup();
  }
});

test('createMcpHandler: memory_record supports assistantText & perceived, employee_boot supports tier & cfg.defaults', async () => {
  const store = new Store(':memory:');
  const cfg = loadConfig();
  cfg.neuron.enabled = false;
  cfg.defaults = { userId: 'chief', agentId: 'nova' };
  const handle = createMcpHandler({ store, cfg });

  try {
    // Upsert nova using custom default agent
    const up = await handle(makeReq(1, 'tools/call', {
      name: 'employee_manage',
      arguments: { action: 'upsert', agentId: 'nova', name: '诺娃', role: '主伙伴' },
    }));
    assert.equal(up.result.isError, undefined);

    // memory_record with assistantText + perceived (omitting agentId/userId to test cfg.defaults)
    const rec = await handle(makeReq(2, 'tools/call', {
      name: 'memory_record',
      arguments: {
        mode: 'interaction',
        userText: '这个 bug 真烦人，不过你查得挺快的，辛苦了',
        assistantText: '问题定位在 SQLite 事务回滚，我马上修好给你验。',
        perceived: {
          target: 'task',
          surfacePolarity: -0.3,
          intentPolarity: 0.4,
          boundaryViolation: false,
          eventType: 'help',
          summary: '用户吐槽 bug 并肯定排查效率',
        },
      },
    }));
    assert.equal(rec.result.isError, undefined);
    assert.match(rec.result.content[0].text, /nova\/chief/);
    assert.match(rec.result.content[0].text, /assistant=recorded/);

    // Verify both user and assistant turns are stored without duplication
    const turns = store.listTurns('agent:nova::chief', 10);
    const userTurns = turns.filter((t) => t.role === 'user');
    const assistantTurns = turns.filter((t) => t.role === 'assistant');
    assert.equal(userTurns.length, 1);
    assert.equal(assistantTurns.length, 1);
    assert.equal(assistantTurns[0].text, '问题定位在 SQLite 事务回滚，我马上修好给你验。');

    // Invalid perceived type -> toolError
    const badPerceived = await handle(makeReq(3, 'tools/call', {
      name: 'memory_record',
      arguments: {
        mode: 'interaction',
        userText: '测试',
        perceived: ['not-an-object'],
      },
    }));
    assert.equal(badPerceived.result.isError, true);
    assert.match(badPerceived.result.content[0].text, /Invalid perceived/);

    // employee_boot with tier='standard' and cfg.defaults
    const bootStd = await handle(makeReq(4, 'tools/call', {
      name: 'employee_boot',
      arguments: { tier: 'standard' },
    }));
    assert.equal(bootStd.result.isError, undefined);
    assert.match(bootStd.result.content[0].text, /诺娃/);

    // Invalid tier -> toolError
    const badTier = await handle(makeReq(5, 'tools/call', {
      name: 'employee_boot',
      arguments: { tier: 'ultra' },
    }));
    assert.equal(badTier.result.isError, true);
    assert.match(badTier.result.content[0].text, /Invalid tier/);
  } finally {
    store.close();
  }
});
