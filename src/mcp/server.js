import process from 'node:process';
import { Engine } from '../dialogue/turn.js';
import {
  WORK_MEMORY_KINDS,
  saveWorkMemory,
  searchWorkMemories,
} from '../memory/work/ledger.js';
import {
  buildBootPacket,
  saveHandoff,
} from '../memory/work/handoff.js';
import { round } from '../core/util.js';

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = Object.freeze({
  name: 'relationship-memory',
  version: '0.2.0',
});

export const MCP_TOOLS = Object.freeze([
  {
    name: 'employee_boot',
    description: 'Load a compact, token-budgeted employee boot card (persona, relationship/affect, latest handoff, top work memories).',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Employee agent ID', default: 'hakimi' },
        userId: { type: 'string', description: 'User ID', default: 'boss' },
        project: { type: 'string', description: 'Project namespace', default: 'global' },
        tier: {
          type: 'string',
          enum: ['auto', 'compact', 'standard', 'deep'],
          default: 'auto',
          description: 'Elastic boot tier: auto, compact (600), standard (1200), deep (2000)',
        },
        tokenBudget: { type: 'number', description: 'Explicit max token budget override for boot card' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'employee_manage',
    description: 'Create/update an employee persona, add a shared meme, add a growth note, or list all registered employees.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['upsert', 'list', 'add_meme', 'add_growth'],
          description: 'Management operation',
        },
        agentId: { type: 'string', description: 'Employee agent ID (required except list)' },
        name: { type: 'string', description: 'Display name (for upsert)' },
        role: { type: 'string', description: 'Role title (for upsert)' },
        personaSummary: { type: 'string', description: 'Short persona summary (for upsert)' },
        styleTraits: {
          type: 'array',
          items: { type: 'string' },
          description: 'Communication style traits (for upsert)',
        },
        boundaries: {
          type: 'array',
          items: { type: 'string' },
          description: 'Operational boundaries (for upsert)',
        },
        text: { type: 'string', description: 'Meme or growth note text (for add_meme/add_growth)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_record',
    description: 'Record a work memory and/or an offline emotional interaction turn (0 external LLM calls).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['work', 'interaction', 'both'],
          default: 'work',
          description: 'What to record: work memory, emotional interaction, or both',
        },
        agentId: { type: 'string', default: 'hakimi', description: 'Employee agent ID' },
        userId: { type: 'string', default: 'boss', description: 'User ID' },
        project: { type: 'string', default: 'global', description: 'Project namespace' },
        kind: {
          type: 'string',
          enum: [...WORK_MEMORY_KINDS],
          description: 'Work memory category (required for work/both)',
        },
        title: { type: 'string', description: 'Short title (required for work/both)' },
        content: { type: 'string', description: 'Memory content (required for work/both)' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags',
        },
        importance: { type: 'number', description: 'Importance 0..1 (default 0.5)' },
        supersedesId: { type: 'integer', description: 'Existing work memory ID superseded by this record' },
        userText: { type: 'string', description: 'User utterance for interaction turn (required for interaction/both)' },
        assistantText: { type: 'string', description: 'Optional assistant reply text for bidirectional interaction logging' },
        perceived: {
          type: 'object',
          description: 'Optional structured perception context supplied by the chatting brain (no second LLM API key needed)',
          properties: {
            target: { type: 'string', description: 'Target of utterance/emotion (e.g. task, agent, self, other)' },
            surfacePolarity: { type: 'number', description: 'Surface polarity (-1..1)' },
            intentPolarity: { type: 'number', description: 'Underlying intent polarity (-1..1)' },
            boundaryViolation: { type: 'boolean', description: 'Whether utterance violates boundaries' },
            eventType: { type: 'string', description: 'Optional event type classification' },
            summary: { type: 'string', description: 'Optional concise event summary' },
          },
          additionalProperties: true,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_recall',
    description: 'Search work memories via FTS5/LIKE (Chinese & English) with optional temporal history.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (empty lists top memories)' },
        agentId: { type: 'string', default: 'hakimi', description: 'Employee agent ID' },
        userId: { type: 'string', default: 'boss', description: 'User ID' },
        project: { type: 'string', description: 'Optional project filter' },
        kind: {
          type: 'string',
          enum: [...WORK_MEMORY_KINDS],
          description: 'Optional category filter',
        },
        includeSuperseded: { type: 'boolean', default: false, description: 'Include superseded records' },
        limit: { type: 'integer', default: 5, description: 'Max results to return' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'handoff_save',
    description: 'Save a structured cross-session handoff snapshot (auto-closes prior open handoff for the same scope).',
    inputSchema: {
      type: 'object',
      required: ['goal', 'nextStep'],
      properties: {
        agentId: { type: 'string', default: 'hakimi', description: 'Employee agent ID' },
        userId: { type: 'string', default: 'boss', description: 'User ID' },
        project: { type: 'string', default: 'global', description: 'Project namespace' },
        goal: { type: 'string', description: 'Current task/session goal' },
        nextStep: { type: 'string', description: 'Concrete next step for the incoming session' },
        completed: { type: 'array', items: { type: 'string' }, description: 'Completed items' },
        decisions: { type: 'array', items: { type: 'string' }, description: 'Key decisions made' },
        touchedFiles: { type: 'array', items: { type: 'string' }, description: 'Files modified or inspected' },
        openIssues: { type: 'array', items: { type: 'string' }, description: 'Remaining blockers or issues' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sleep_consolidate',
    description: 'Run offline sleep-time consolidation for an employee to replay episodes and adjust memory strengths (0 cloud tokens).',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', default: 'hakimi', description: 'Employee agent ID' },
        userId: { type: 'string', default: 'boss', description: 'User ID' },
        force: { type: 'boolean', default: true, description: 'Force consolidation even below debt threshold' },
      },
      additionalProperties: false,
    },
  },
]);

function toolOk(text) {
  return { content: [{ type: 'text', text: String(text) }] };
}

function toolError(message) {
  return { content: [{ type: 'text', text: String(message) }], isError: true };
}

function cleanStr(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const trimmed = String(value).trim();
  return trimmed || fallback;
}

function toStringArray(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error('Expected an array of strings');
  }
  return value.map((item) => String(item ?? '').trim()).filter(Boolean);
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data = undefined) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher.
 * Returns a JSON-RPC response object, or `null` for notifications (messages without `id`).
 */
export function createMcpHandler({ store, cfg }) {
  if (!store) throw new Error('createMcpHandler requires a Store');
  if (!cfg) throw new Error('createMcpHandler requires a config');

  const defaultAgentId = cleanStr(cfg?.defaults?.agentId, 'hakimi');
  const defaultUserId = cleanStr(cfg?.defaults?.userId, 'boss');
  const VALID_TIERS = new Set(['auto', 'compact', 'standard', 'deep']);
  const engines = new Map();

  function getEngine(agentId, userId) {
    const key = `${agentId}::${userId}`;
    let engine = engines.get(key);
    if (!engine) {
      engine = new Engine({ store, cfg, agentId, userId, llm: null });
      engines.set(key, engine);
    }
    return engine;
  }

  function handleEmployeeBoot(args) {
    const agentId = cleanStr(args.agentId, defaultAgentId);
    const userId = cleanStr(args.userId, defaultUserId);
    const project = cleanStr(args.project, 'global');
    const tier = cleanStr(args.tier, 'auto');
    if (!VALID_TIERS.has(tier)) {
      return toolError(`Invalid tier "${tier}". Expected one of: auto, compact, standard, deep`);
    }

    let tokenBudget;
    if (args.tokenBudget !== undefined) {
      tokenBudget = Number(args.tokenBudget);
      if (!Number.isFinite(tokenBudget) || tokenBudget <= 0) {
        return toolError('Invalid tokenBudget: must be a positive number');
      }
    }

    const packet = buildBootPacket({
      store,
      cfg,
      agentId,
      userId,
      project,
      tokenBudget,
      tier,
    });

    let text = packet.text;
    if (!packet.agent) {
      const registered = store.listAgents().map((a) => a.agentId);
      const hint = registered.length
        ? `[hint] Agent "${agentId}" is not registered. Available: ${registered.join(', ')}`
        : `[hint] Agent "${agentId}" is not registered. No agents registered yet (use employee_manage action="upsert").`;
      text = `${text}\n${hint}`;
    }

    return toolOk(text);
  }

  function handleEmployeeManage(args) {
    const action = cleanStr(args.action);
    if (!action) return toolError('Missing required argument: action');

    if (action === 'list') {
      const agents = store.listAgents();
      if (!agents.length) return toolOk('No registered employees.');
      const lines = agents.map((a) => {
        const meta = [`role=${a.role}`];
        if (a.sharedMemes.length) meta.push(`memes=${a.sharedMemes.length}`);
        if (a.growthNotes.length) meta.push(`growth=${a.growthNotes.length}`);
        const summary = a.personaSummary ? ` | ${a.personaSummary}` : '';
        return `- ${a.agentId}: ${a.name} (${meta.join(', ')})${summary}`;
      });
      return toolOk(lines.join('\n'));
    }

    const agentId = cleanStr(args.agentId);
    if (!agentId) return toolError(`Missing required argument: agentId (for action="${action}")`);

    if (action === 'upsert') {
      const existing = store.getAgent(agentId);
      const name = cleanStr(args.name, existing?.name ?? '');
      if (!name) return toolError('Missing required argument: name (for new employee upsert)');
      const agent = store.upsertAgent({
        agentId,
        name,
        role: args.role !== undefined ? cleanStr(args.role, 'assistant') : undefined,
        personaSummary: args.personaSummary !== undefined ? String(args.personaSummary).trim() : undefined,
        styleTraits: toStringArray(args.styleTraits),
        boundaries: toStringArray(args.boundaries),
      });
      return toolOk(
        `Saved employee ${agent.agentId} (${agent.name} | role=${agent.role})`
        + (agent.personaSummary ? `: ${agent.personaSummary}` : ''),
      );
    }

    if (action === 'add_meme') {
      const text = cleanStr(args.text);
      if (!text) return toolError('Missing required argument: text (for action="add_meme")');
      const agent = store.addSharedMeme(agentId, text);
      return toolOk(`Added meme to ${agent.agentId} (total=${agent.sharedMemes.length}): ${text}`);
    }

    if (action === 'add_growth') {
      const text = cleanStr(args.text);
      if (!text) return toolError('Missing required argument: text (for action="add_growth")');
      const agent = store.appendAgentGrowth(agentId, text);
      return toolOk(`Added growth note to ${agent.agentId} (total=${agent.growthNotes.length}): ${text}`);
    }

    return toolError(`Invalid action "${action}". Expected one of: upsert, list, add_meme, add_growth`);
  }

  function handleMemoryRecord(args) {
    const mode = cleanStr(args.mode, 'work');
    if (mode !== 'work' && mode !== 'interaction' && mode !== 'both') {
      return toolError(`Invalid mode "${mode}". Expected one of: work, interaction, both`);
    }

    const agentId = cleanStr(args.agentId, defaultAgentId);
    const userId = cleanStr(args.userId, defaultUserId);
    const project = cleanStr(args.project, 'global');

    const wantsWork = mode === 'work' || mode === 'both';
    const wantsInteraction = mode === 'interaction' || mode === 'both';

    if (wantsWork) {
      if (!cleanStr(args.kind)) return toolError('Missing required argument: kind');
      if (!cleanStr(args.title)) return toolError('Missing required argument: title');
      if (!cleanStr(args.content)) return toolError('Missing required argument: content');
    }
    if (wantsInteraction && !cleanStr(args.userText)) {
      return toolError('Missing required argument: userText (required for interaction/both)');
    }
    if (
      args.perceived !== undefined
      && args.perceived !== null
      && (typeof args.perceived !== 'object' || Array.isArray(args.perceived))
    ) {
      return toolError('Invalid perceived: must be an object');
    }

    const parts = [];

    if (wantsWork) {
      const saved = saveWorkMemory(store, {
        agentId,
        userId,
        project,
        kind: cleanStr(args.kind),
        title: cleanStr(args.title),
        content: cleanStr(args.content),
        tags: toStringArray(args.tags),
        importance: args.importance,
        supersedesId: args.supersedesId,
      });
      const sup = args.supersedesId != null ? ` (superseded #${args.supersedesId})` : '';
      parts.push(`Work memory #${saved.id} [${saved.kind}] saved in ${saved.agentId}/${saved.project}: ${saved.title}${sup}`);
    }

    if (wantsInteraction) {
      const engine = getEngine(agentId, userId);
      const assistantText = cleanStr(args.assistantText);
      const perceived = args.perceived ?? undefined;
      const turnOptions = {};
      if (assistantText) turnOptions.assistantText = assistantText;
      if (perceived) turnOptions.perceived = perceived;

      const trace = engine.turn(cleanStr(args.userText), turnOptions);
      if (assistantText) {
        const recentTurns = store.listTurns(engine.userId, 2);
        const alreadyRecorded = recentTurns.some(
          (t) => t.role === 'assistant' && t.text === assistantText,
        );
        if (!alreadyRecorded) {
          store.addTurn({
            userId: engine.userId,
            sessionId: engine.sessionId,
            ts: new Date(),
            role: 'assistant',
            text: assistantText,
          });
        }
      }

      const rel = trace.relation;
      const asm = trace.asm;
      parts.push(
        `Interaction turn #${trace.turn} (${agentId}/${userId}): `
        + `event=${trace.event ? trace.event.type : 'none'} | `
        + `VAD=(${round(asm.v, 2)}, ${round(asm.a, 2)}, ${round(asm.d, 2)}) | `
        + `stock=${round(rel.stock, 2)} | repair=${trace.repair.after}`
        + (assistantText ? ' | assistant=recorded' : ''),
      );
    }

    return toolOk(parts.join('\n'));
  }

  function handleMemoryRecall(args) {
    const agentId = cleanStr(args.agentId, defaultAgentId);
    const userId = cleanStr(args.userId, defaultUserId);
    const project = cleanStr(args.project) || null;
    const kind = cleanStr(args.kind) || null;
    const query = args.query === undefined || args.query === null ? '' : String(args.query);
    const includeSuperseded = Boolean(args.includeSuperseded);
    const limit = args.limit === undefined ? 5 : Number(args.limit);
    if (!Number.isFinite(limit) || limit < 1) {
      return toolError('Invalid limit: must be a positive integer');
    }

    const hits = searchWorkMemories(store, {
      query,
      agentId,
      userId,
      project,
      kind,
      includeSuperseded,
      limit: Math.floor(limit),
    });

    if (!hits.length) {
      return toolOk('No matching work memories found.');
    }

    const lines = hits.map((m) => {
      const tagStr = m.tags.length ? ` #${m.tags.join(' #')}` : '';
      const supStr = m.supersededBy != null ? ` -> #${m.supersededBy}` : '';
      return `#${m.id} [${m.kind}|${m.status}${supStr}] (${m.project}, s=${round(m.score, 2)}) ${m.title}: ${m.content}${tagStr}`;
    });
    return toolOk(lines.join('\n'));
  }

  function handleHandoffSave(args) {
    const agentId = cleanStr(args.agentId, defaultAgentId);
    const userId = cleanStr(args.userId, defaultUserId);
    const project = cleanStr(args.project, 'global');
    const goal = cleanStr(args.goal);
    const nextStep = cleanStr(args.nextStep);

    if (!goal) return toolError('Missing required argument: goal');
    if (!nextStep) return toolError('Missing required argument: nextStep');

    const handoff = saveHandoff(store, {
      agentId,
      userId,
      project,
      goal,
      nextStep,
      completed: toStringArray(args.completed),
      decisions: toStringArray(args.decisions),
      touchedFiles: toStringArray(args.touchedFiles),
      openIssues: toStringArray(args.openIssues),
    });

    return toolOk(
      `Handoff #${handoff.id} saved (${handoff.agentId}/${handoff.userId}/${handoff.project}, status=${handoff.status})\n`
      + `Goal: ${handoff.goal}\n`
      + `Next: ${handoff.nextStep}`,
    );
  }

  function handleSleepConsolidate(args) {
    const agentId = cleanStr(args.agentId, defaultAgentId);
    const userId = cleanStr(args.userId, defaultUserId);
    const force = args.force === undefined ? true : Boolean(args.force);

    const engine = getEngine(agentId, userId);
    const report = engine.consolidate({ force });

    if (report.skipped) {
      return toolOk(
        `Consolidation skipped (${agentId}/${userId}): ${report.reason} | debt=${report.debt}`,
      );
    }

    const lines = [
      `Consolidation run #${report.runId} (${agentId}/${userId}): `
      + `events=${report.eventsIn}, episodes=${report.episodes.length}, `
      + `replayed=${report.replayed}, gained=${report.strengthGained}, decayed=${report.strengthDecayed}`,
    ];
    for (const ep of report.episodes.slice(0, 5)) {
      lines.push(`- [${ep.dominantType}] (${ep.eventCount} events) ${ep.summary}`);
    }
    return toolOk(lines.join('\n'));
  }

  const dispatchTool = {
    employee_boot: handleEmployeeBoot,
    employee_manage: handleEmployeeManage,
    memory_record: handleMemoryRecord,
    memory_recall: handleMemoryRecall,
    handoff_save: handleHandoffSave,
    sleep_consolidate: handleSleepConsolidate,
  };

  return async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return jsonRpcError(null, -32600, 'Invalid Request');
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    const { id, method, params } = message;

    if (typeof method !== 'string' || !method) {
      return hasId ? jsonRpcError(id, -32600, 'Invalid Request: missing method') : null;
    }

    // Notifications (no id) never produce a response
    if (!hasId || method === 'notifications/initialized') {
      return null;
    }

    if (method === 'initialize') {
      return jsonRpcResult(id, {
        protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools: MCP_TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};

      if (typeof toolName !== 'string' || !toolName) {
        return jsonRpcResult(id, toolError('Missing tool name'));
      }
      if (typeof toolArgs !== 'object' || toolArgs === null || Array.isArray(toolArgs)) {
        return jsonRpcResult(id, toolError('Tool arguments must be an object'));
      }

      const fn = dispatchTool[toolName];
      if (!fn) {
        return jsonRpcResult(id, toolError(`Unknown tool: ${toolName}`));
      }

      try {
        const result = fn(toolArgs);
        return jsonRpcResult(id, result);
      } catch (err) {
        return jsonRpcResult(id, toolError(`Error: ${err?.message ?? String(err)}`));
      }
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  };
}

/**
 * Start a newline-delimited JSON-RPC 2.0 MCP server over stdio streams.
 * Never writes non-JSON-RPC output to `output`.
 */
export function startStdioServer({
  store,
  cfg,
  input = process.stdin,
  output = process.stdout,
  onEnd = null,
}) {
  const handleMessage = createMcpHandler({ store, cfg });
  let buffer = '';
  let closed = false;
  let queue = Promise.resolve();

  function writeJson(obj) {
    if (closed || !obj) return;
    output.write(`${JSON.stringify(obj)}\n`);
  }

  function enqueueLine(rawLine) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line) return;

    queue = queue.then(async () => {
      if (closed) return;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        writeJson(jsonRpcError(null, -32700, 'Parse error'));
        return;
      }

      try {
        const response = await handleMessage(parsed);
        if (response !== null && response !== undefined) {
          writeJson(response);
        }
      } catch (err) {
        const id = parsed && typeof parsed === 'object' && parsed.id !== undefined ? parsed.id : null;
        writeJson(jsonRpcError(id, -32603, err?.message ?? 'Internal error'));
      }
    });
  }

  function onData(chunk) {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      enqueueLine(line);
    }
  }

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  function onInputEnd() {
    if (buffer.trim()) {
      enqueueLine(buffer);
      buffer = '';
    }
    queue.finally(() => {
      if (typeof onEnd === 'function') onEnd();
      resolveDone();
    });
  }

  input.on('data', onData);
  input.on('end', onInputEnd);
  if (typeof input.resume === 'function') {
    input.resume();
  }

  return {
    handleMessage,
    done,
    close() {
      if (closed) return;
      closed = true;
      input.off('data', onData);
      input.off('end', onInputEnd);
      resolveDone();
    },
  };
}
