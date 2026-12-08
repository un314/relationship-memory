import {
  iso,
  jparse,
  jstr,
  resolveScopeUserId,
  round,
  tokenEstimate,
  truncateToTokens,
} from '../../core/util.js';
import { listWorkMemories } from './ledger.js';

function normalizeList(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => String(item ?? '').trim()).filter(Boolean);
}

function rowToHandoff(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    agentId: row.agent_id,
    userId: row.user_id,
    project: row.project,
    goal: row.goal,
    completed: jparse(row.completed, []),
    decisions: jparse(row.decisions, []),
    touchedFiles: jparse(row.touched_files, []),
    openIssues: jparse(row.open_issues, []),
    nextStep: row.next_step,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function saveHandoff(store, input) {
  if (!store?.db) throw new Error('saveHandoff requires a Store');
  const agentId = String(input?.agentId ?? 'default').trim() || 'default';
  const userId = String(input?.userId ?? 'default').trim() || 'default';
  const project = String(input?.project ?? 'global').trim() || 'global';
  const goal = String(input?.goal ?? '').trim();
  const nextStep = String(input?.nextStep ?? '').trim();

  if (!goal) throw new Error('saveHandoff requires a non-empty goal');
  if (!nextStep) throw new Error('saveHandoff requires a non-empty nextStep');

  const completed = normalizeList(input?.completed);
  const decisions = normalizeList(input?.decisions);
  const touchedFiles = normalizeList(input?.touchedFiles);
  const openIssues = normalizeList(input?.openIssues);
  const nowTs = iso(input?.now ?? new Date());

  const { db } = store;
  let newId;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      UPDATE handoffs
      SET status = 'closed'
      WHERE agent_id = ? AND user_id = ? AND project = ? AND status = 'open'
    `).run(agentId, userId, project);

    const res = db.prepare(`
      INSERT INTO handoffs(
        agent_id, user_id, project, goal, completed, decisions,
        touched_files, open_issues, next_step, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `).run(
      agentId,
      userId,
      project,
      goal,
      jstr(completed),
      jstr(decisions),
      jstr(touchedFiles),
      jstr(openIssues),
      nextStep,
      nowTs,
    );
    newId = Number(res.lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return rowToHandoff(db.prepare('SELECT * FROM handoffs WHERE id = ?').get(newId));
}

export function getLatestHandoff(store, {
  agentId = 'default',
  userId = 'default',
  project = 'global',
  includeClosed = false,
} = {}) {
  if (!store?.db) throw new Error('getLatestHandoff requires a Store');
  const openRow = store.db.prepare(`
    SELECT * FROM handoffs
    WHERE agent_id = ? AND user_id = ? AND project = ? AND status = 'open'
    ORDER BY id DESC
    LIMIT 1
  `).get(agentId || 'default', userId || 'default', project || 'global');

  if (openRow || !includeClosed) return rowToHandoff(openRow);

  const anyRow = store.db.prepare(`
    SELECT * FROM handoffs
    WHERE agent_id = ? AND user_id = ? AND project = ?
    ORDER BY id DESC
    LIMIT 1
  `).get(agentId || 'default', userId || 'default', project || 'global');
  return rowToHandoff(anyRow);
}

export function listHandoffs(store, {
  agentId = 'default',
  userId = 'default',
  project = null,
  status = null,
  limit = 20,
} = {}) {
  if (!store?.db) throw new Error('listHandoffs requires a Store');
  const clauses = ['agent_id = ?', 'user_id = ?'];
  const params = [agentId || 'default', userId || 'default'];
  if (project) {
    clauses.push('project = ?');
    params.push(project);
  }
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  const rows = store.db.prepare(`
    SELECT * FROM handoffs
    WHERE ${clauses.join(' AND ')}
    ORDER BY id DESC
    LIMIT ?
  `).all(...params, Math.max(1, Number(limit ?? 20)));
  return rows.map(rowToHandoff);
}

function buildRelationSummary(store, scopeUserId) {
  const asm = store.getAsm(scopeUserId);
  const relation = store.getRelation(scopeUserId);
  const repair = store.getRepair(scopeUserId);
  if (!asm && !relation && !repair) return null;

  const parts = [];
  if (relation) {
    const unresolvedCount = relation.unresolved?.length ?? 0;
    const trendSign = relation.trend >= 0 ? '+' : '';
    parts.push(
      `关系=${relation.declaredType} 存量=${round(relation.stock, 2)} 趋势=${trendSign}${round(relation.trend, 2)}`
      + (unresolvedCount ? ` 未结冲突=${unresolvedCount}` : ''),
    );
  }
  if (asm) {
    parts.push(`情感推断 V=${round(asm.v, 2)} A=${round(asm.a, 2)} D=${round(asm.d, 2)} (n=${asm.n})`);
  }
  if (repair && repair.state !== 'normal') {
    parts.push(`修复态=${repair.state}(尝试=${repair.attempts})`);
  }

  return {
    scopeUserId,
    asm,
    relation,
    repair,
    text: parts.join('｜'),
  };
}

function formatPersonaBlock(agent, agentId, project) {
  if (!agent) {
    return `【启动卡】员工=${agentId}｜项目=${project}`;
  }
  const lines = [`【员工身份】${agent.name}（${agent.agentId}｜${agent.role}）｜项目=${project}`];
  if (agent.personaSummary) lines.push(`定位：${agent.personaSummary}`);
  if (agent.styleTraits.length) lines.push(`风格：${agent.styleTraits.slice(0, 6).join('、')}`);
  if (agent.boundaries.length) lines.push(`边界：${agent.boundaries.slice(0, 4).join('；')}`);
  if (agent.sharedMemes.length) {
    lines.push(`共同梗：${agent.sharedMemes.slice(-4).join('、')}`);
  }
  return lines.join('\n');
}

function formatHandoffBlock(handoff) {
  if (!handoff) return '';
  const lines = [
    `【上次交接 #${handoff.id}】`,
    `目标：${handoff.goal}`,
    `下一步：${handoff.nextStep}`,
  ];
  if (handoff.decisions.length) {
    lines.push(`关键决策：${handoff.decisions.slice(0, 4).join('；')}`);
  }
  if (handoff.touchedFiles.length) {
    lines.push(`涉及文件：${handoff.touchedFiles.slice(0, 5).join('、')}`);
  }
  if (handoff.openIssues.length) {
    lines.push(`未决问题：${handoff.openIssues.slice(0, 4).join('；')}`);
  }
  return lines.join('\n');
}

function formatWorkMemoriesBlock(memories, maxItems) {
  const picked = memories.slice(0, maxItems);
  if (!picked.length) return '';
  const lines = ['【工作记忆】'];
  for (const mem of picked) {
    const compactContent = mem.content.length > 90
      ? `${mem.content.slice(0, 89)}…`
      : mem.content;
    lines.push(`- [${mem.kind}] ${mem.title}：${compactContent}`);
  }
  return lines.join('\n');
}

export function buildBootPacket({
  store,
  cfg = null,
  agentId = 'default',
  userId = 'default',
  project = 'global',
  tokenBudget = 600,
}) {
  if (!store?.db) throw new Error('buildBootPacket requires a Store');
  const budget = Math.max(1, Math.floor(Number(tokenBudget ?? 600)));
  const charsPerToken = cfg?.context?.charsPerToken ?? 1.6;
  const scopeUserId = resolveScopeUserId(userId, agentId);

  const agent = store.getAgent(agentId);
  const relationSummary = buildRelationSummary(store, scopeUserId);
  const handoff = getLatestHandoff(store, { agentId, userId, project });
  const workMemories = listWorkMemories(store, {
    agentId,
    userId,
    project,
    limit: 8,
  });

  const personaBlock = formatPersonaBlock(agent, agentId, project);
  const relationBlock = relationSummary?.text ? `【关系与情感】${relationSummary.text}` : '';
  const handoffBlock = formatHandoffBlock(handoff);

  // Assemble incrementally under tokenBudget, trimming lower-priority memory items first
  let chosenText = '';
  for (let memCount = workMemories.length; memCount >= 0; memCount -= 1) {
    const memBlock = formatWorkMemoriesBlock(workMemories, memCount);
    const candidate = [personaBlock, relationBlock, handoffBlock, memBlock]
      .filter(Boolean)
      .join('\n');
    chosenText = candidate;
    if (tokenEstimate(candidate, charsPerToken) <= budget) {
      break;
    }
  }

  // Final hard guard so tokenBudget is never exceeded even under very tight budgets
  let text = chosenText;
  if (tokenEstimate(text, charsPerToken) > budget) {
    text = truncateToTokens(text, budget, charsPerToken);
  }
  const tokens = tokenEstimate(text, charsPerToken);

  return {
    text,
    tokens,
    budget,
    agent,
    handoff,
    workMemories,
    relationSummary,
  };
}
