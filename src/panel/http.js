/**
 * 本地可视化面板服务：零第三方依赖，只用 node:http。
 *
 * 边界：
 * - 面板只读展示 + 轻量操作（对话 / 核对 / 声明关系类型），不改动确定性核心。
 * - 默认只监听 127.0.0.1，不对外暴露；数据不出本机。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from '../dialogue/turn.js';
import { PROJECT_ROOT } from '../core/config.js';
import { resolveLlmConfig } from '../expression/language.js';
import { applyRelationEvent } from '../relation/account.js';
import { decayFactor, intensity, tierOf, tierCounts } from '../memory/ledger/tma.js';
import { daysBetween, resolveScopeUserId, round } from '../core/util.js';
import {
  saveWorkMemory,
  listWorkMemories,
  searchWorkMemories,
} from '../memory/work/ledger.js';
import {
  saveHandoff,
  getLatestHandoff,
  listHandoffs,
  buildBootPacket,
} from '../memory/work/handoff.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const DECLARED_TYPES = new Set(['知己', '朋友', '家人', '虚拟恋人', '未定义']);
const AUDIT_RESULTS = new Set(['confirm', 'deny', 'correct', 'skip']);
const BOOT_TIER_NAMES = new Set(['auto', 'compact', 'standard', 'deep']);

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function decorateEvents(events, now, cfg) {
  return events.map((event) => ({
    ...event,
    ageDays: round(Math.max(0, daysBetween(event.ts, now)), 1),
    decay: round(decayFactor(event, now, cfg), 4),
    intensity: intensity(event, now, cfg),
    tier: tierOf(event, now, cfg),
  }));
}

/** 用事件序列重放 RM 存量/趋势，用于画趋势线（只影响展示）。 */
function relationSeries(events, cfg, declaredAt, initialStock) {
  let rel = {
    userId: 'replay',
    declaredType: '未定义',
    declaredAt,
    stock: initialStock,
    trend: 0,
    unresolved: [],
    lastRepair: null,
    openDebts: [],
    updatedAt: declaredAt,
  };
  const points = [{ ts: declaredAt, stock: rel.stock, trend: 0 }];
  for (const event of events) {
    rel = applyRelationEvent(rel, event, new Date(event.ts), cfg);
    points.push({ ts: event.ts, stock: rel.stock, trend: rel.trend });
  }
  return { points: points.slice(-200), stock: round(rel.stock), trend: round(rel.trend) };
}

function llmInfo(cfg, llm) {
  const resolved = resolveLlmConfig(cfg);
  return {
    enabled: resolved.enabled,
    ready: Boolean(llm),
    provider: resolved.provider,
    label: resolved.label,
    model: resolved.model,
    apiKeyEnv: resolved.apiKeyEnv,
    missing: resolved.missing,
  };
}

function serveStatic(req, res, publicDir, url) {
  let relative = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    relative = decodeURIComponent(relative);
  } catch {
    sendJson(res, 400, { error: '非法路径' });
    return;
  }
  const rootDir = path.resolve(publicDir);
  const target = path.resolve(rootDir, `.${relative}`);
  if (target !== rootDir && !target.startsWith(rootDir + path.sep)) {
    sendJson(res, 403, { error: '路径越界' });
    return;
  }

  fs.readFile(target, (error, buffer) => {
    if (error) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const type = MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : buffer);
  });
}

function parseList(value) {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[,，、\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * 创建面板 HTTP 服务（不自动 listen，便于测试用端口 0）。
 */
export function createPanelServer({
  store,
  cfg,
  llm = null,
  publicDir = path.join(PROJECT_ROOT, 'public'),
  defaultUser = 'default',
  defaultAgent = 'default',
  now = () => new Date(),
} = {}) {
  if (!store) throw new Error('createPanelServer 需要 store');
  if (!cfg) throw new Error('createPanelServer 需要 cfg');

  const engines = new Map();
  const engineFor = (userId, agentId = defaultAgent) => {
    const key = resolveScopeUserId(userId, agentId);
    if (!engines.has(key)) {
      engines.set(key, new Engine({ store, cfg, userId, agentId, llm }));
    }
    return engines.get(key);
  };

  const userOf = (url, body = {}) => {
    const fromQuery = url?.searchParams?.get('user');
    const fromBody = typeof body.user === 'string' ? body.user : null;
    return (fromBody || fromQuery || defaultUser).trim() || defaultUser;
  };

  const agentOf = (url, body = {}) => {
    const fromBody = typeof body.agentId === 'string'
      ? body.agentId
      : (typeof body.agent === 'string' ? body.agent : null);
    const fromQuery = url?.searchParams?.get('agent') || url?.searchParams?.get('agentId');
    return (fromBody || fromQuery || defaultAgent).trim() || defaultAgent;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const route = url.pathname;

    try {
      if (!route.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        serveStatic(req, res, publicDir, url);
        return;
      }

      if (req.method === 'GET' && route === '/api/health') {
        sendJson(res, 200, { ok: true, now: now().toISOString(), llm: llmInfo(cfg, llm) });
        return;
      }

      if (req.method === 'GET' && route === '/api/agents') {
        const agents = store.listAgents().map((agent) => ({
          ...agent,
          traits: store.listAgentTraits(agent.agentId),
        }));
        sendJson(res, 200, { agents });
        return;
      }

      if (req.method === 'POST' && route === '/api/agents') {
        const body = await readBody(req);
        const agentId = String(body.agentId ?? body.agent ?? '').trim();
        const name = String(body.name ?? '').trim();
        if (!agentId || !name) {
          sendJson(res, 400, { error: '缺少必填字段 agentId 或 name' });
          return;
        }
        const at = now();
        let agent = store.upsertAgent({
          agentId,
          name,
          role: body.role,
          personaSummary: body.personaSummary,
          styleTraits: parseList(body.styleTraits),
          boundaries: parseList(body.boundaries),
          sharedMemes: parseList(body.sharedMemes),
          growthNotes: Array.isArray(body.growthNotes) ? body.growthNotes : undefined,
          now: at,
        });
        if (typeof body.sharedMeme === 'string' && body.sharedMeme.trim()) {
          agent = store.addSharedMeme(agentId, body.sharedMeme.trim(), at);
        }
        if (typeof body.growthNote === 'string' && body.growthNote.trim()) {
          agent = store.appendAgentGrowth(agentId, body.growthNote.trim(), at);
        }
        sendJson(res, 201, { agent });
        return;
      }

      if (req.method === 'GET' && route === '/api/work-memories') {
        const agentId = agentOf(url);
        const userId = userOf(url);
        const project = (url.searchParams.get('project') ?? '').trim() || null;
        const kind = (url.searchParams.get('kind') ?? '').trim() || null;
        const q = (url.searchParams.get('q') ?? '').trim();
        const allRaw = (url.searchParams.get('all') ?? '').trim().toLowerCase();
        const includeSuperseded = allRaw === '1' || allRaw === 'true';
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));

        const memories = q
          ? searchWorkMemories(store, {
              agentId,
              userId,
              project,
              kind,
              query: q,
              includeSuperseded,
              limit,
              now: now(),
            })
          : listWorkMemories(store, {
              agentId,
              userId,
              project,
              kind,
              includeSuperseded,
              limit,
            });
        sendJson(res, 200, { agent: agentId, user: userId, memories });
        return;
      }

      if (req.method === 'POST' && route === '/api/work-memories') {
        const body = await readBody(req);
        const agentId = agentOf(url, body);
        const userId = userOf(url, body);
        const memory = saveWorkMemory(store, {
          agentId,
          userId,
          project: body.project,
          kind: body.kind,
          title: body.title,
          content: body.content,
          tags: parseList(body.tags) ?? [],
          importance: body.importance,
          status: body.status,
          supersedesId: body.supersedesId,
          now: now(),
        });
        sendJson(res, 201, { memory });
        return;
      }

      if (req.method === 'GET' && route === '/api/handoffs') {
        const agentId = agentOf(url);
        const userId = userOf(url);
        const project = (url.searchParams.get('project') ?? '').trim() || null;
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        const history = listHandoffs(store, { agentId, userId, project, limit });
        const latest = getLatestHandoff(store, {
          agentId,
          userId,
          project: project || 'global',
        }) ?? (!project ? (history.find((item) => item.status === 'open') ?? null) : null);
        sendJson(res, 200, { agent: agentId, user: userId, latest, history });
        return;
      }

      if (req.method === 'POST' && route === '/api/handoffs') {
        const body = await readBody(req);
        const agentId = agentOf(url, body);
        const userId = userOf(url, body);
        const handoff = saveHandoff(store, {
          agentId,
          userId,
          project: body.project,
          goal: body.goal,
          completed: parseList(body.completed) ?? [],
          decisions: parseList(body.decisions) ?? [],
          touchedFiles: parseList(body.touchedFiles) ?? [],
          openIssues: parseList(body.openIssues) ?? [],
          nextStep: body.nextStep,
          now: now(),
        });
        sendJson(res, 201, { handoff });
        return;
      }

      if (req.method === 'GET' && route === '/api/boot') {
        const agentId = agentOf(url);
        const userId = userOf(url);
        const project = (url.searchParams.get('project') ?? '').trim() || 'global';
        const rawTier = (url.searchParams.get('tier') ?? '').trim() || 'auto';
        if (!BOOT_TIER_NAMES.has(rawTier)) {
          sendJson(res, 400, { error: 'tier 只能是 auto/compact/standard/deep' });
          return;
        }
        const rawBudget = url.searchParams.get('budget');
        let tokenBudget;
        if (rawBudget != null && rawBudget !== '') {
          tokenBudget = Number(rawBudget);
          if (Number.isNaN(tokenBudget) || tokenBudget <= 0) {
            sendJson(res, 400, { error: 'budget 必须为正数' });
            return;
          }
        }
        const packet = buildBootPacket({
          store,
          cfg,
          agentId,
          userId,
          project,
          tokenBudget,
          tier: rawTier,
          now: now(),
        });
        sendJson(res, 200, packet);
        return;
      }

      if (req.method === 'GET' && route === '/api/overview') {
        const userId = userOf(url);
        const agentId = agentOf(url);
        const scopeUserId = resolveScopeUserId(userId, agentId);
        const engine = engineFor(userId, agentId);
        const at = now();
        const status = engine.status(at);
        const events = store.listEvents(scopeUserId, { limit: 2000 });
        const series = relationSeries(
          events,
          cfg,
          status.relation?.declaredAt ?? at.toISOString(),
          cfg.rm.initialStock,
        );

        sendJson(res, 200, {
          ...status,
          agentId,
          agent: store.getAgent(agentId),
          traits: store.listAgentTraits(agentId),
          tiers: tierCounts(events, at, cfg),
          relationSeries: series.points,
          llm: llmInfo(cfg, llm),
          at: at.toISOString(),
        });
        return;
      }

      if (req.method === 'GET' && route === '/api/events') {
        const userId = userOf(url);
        const agentId = agentOf(url);
        const scopeUserId = resolveScopeUserId(userId, agentId);
        const at = now();
        const events = store.listEvents(scopeUserId, { limit: 2000 });
        const decorated = decorateEvents(events, at, cfg).reverse();
        sendJson(res, 200, {
          user: userId,
          agent: agentId,
          at: at.toISOString(),
          counts: tierCounts(events, at, cfg),
          events: decorated,
        });
        return;
      }

      if (req.method === 'GET' && route === '/api/impressions') {
        const userId = userOf(url);
        const agentId = agentOf(url);
        const scopeUserId = resolveScopeUserId(userId, agentId);
        sendJson(res, 200, {
          user: userId,
          agent: agentId,
          thresholds: {
            cMin: cfg.pm.cMin,
            wMin: cfg.pm.wMin,
            nMin: cfg.pm.nMin,
            cooldownDays: cfg.pm.cooldownDays,
            thetaJump: cfg.pm.thetaJump,
          },
          impressions: store.listImpressions(scopeUserId),
        });
        return;
      }

      if (req.method === 'GET' && route === '/api/audits') {
        const userId = userOf(url);
        const agentId = agentOf(url);
        const scopeUserId = resolveScopeUserId(userId, agentId);
        const audits = store.listAudits(scopeUserId).map((audit) => ({
          ...audit,
          open: audit.result == null,
        }));
        sendJson(res, 200, { user: userId, agent: agentId, open: audits.filter((a) => a.open), audits });
        return;
      }

      if (req.method === 'GET' && route === '/api/turns') {
        const userId = userOf(url);
        const agentId = agentOf(url);
        const scopeUserId = resolveScopeUserId(userId, agentId);
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        const turns = store.listTurns(scopeUserId, limit).reverse();
        sendJson(res, 200, { user: userId, agent: agentId, turns });
        return;
      }

      if (req.method === 'POST' && route === '/api/chat') {
        const body = await readBody(req);
        const userId = userOf(url, body);
        const agentId = agentOf(url, body);
        const text = String(body.text ?? '').trim();
        if (!text) {
          sendJson(res, 400, { error: '缺少 text' });
          return;
        }
        const trace = await engineFor(userId, agentId).turnWithLlm(text, { now: now() });
        sendJson(res, 200, { user: userId, agent: agentId, trace });
        return;
      }

      if (req.method === 'POST' && route === '/api/audit-resolve') {
        const body = await readBody(req);
        const userId = userOf(url, body);
        const agentId = agentOf(url, body);
        const auditId = Number(body.id ?? body.auditId);
        const result = String(body.result ?? '');
        if (!auditId) {
          sendJson(res, 400, { error: '缺少审计 id' });
          return;
        }
        if (!AUDIT_RESULTS.has(result)) {
          sendJson(res, 400, { error: `result 只能是 ${[...AUDIT_RESULTS].join('/')}` });
          return;
        }
        const value = body.value != null && body.value !== '' ? Number(body.value) : undefined;
        if (result === 'correct' && (value == null || Number.isNaN(value))) {
          sendJson(res, 400, { error: 'result=correct 需要 0–1 的数值 value' });
          return;
        }
        const resolved = engineFor(userId, agentId).auditResolve(auditId, result, {
          value,
          note: body.note ?? null,
          now: now(),
        });
        sendJson(res, 200, resolved);
        return;
      }

      if (req.method === 'POST' && route === '/api/declare') {
        const body = await readBody(req);
        const userId = userOf(url, body);
        const agentId = agentOf(url, body);
        const type = String(body.type ?? '').trim();
        if (!DECLARED_TYPES.has(type)) {
          sendJson(res, 400, { error: `关系类型只能是 ${[...DECLARED_TYPES].join('/')}` });
          return;
        }
        const relation = engineFor(userId, agentId).setDeclaredType(type, now());
        sendJson(res, 200, { user: userId, agent: agentId, relation });
        return;
      }

      if (req.method === 'POST' && route === '/api/archive') {
        const body = await readBody(req);
        const userId = userOf(url, body);
        const agentId = agentOf(url, body);
        sendJson(res, 200, engineFor(userId, agentId).archive(now()));
        return;
      }

      sendJson(res, 404, { error: `未知接口：${route}` });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /not found/i.test(message) ? 404 : 400;
      sendJson(res, status, { error: message });
    }
  });

  server.on('close', () => engines.clear());
  return server;
}
