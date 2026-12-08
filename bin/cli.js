#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { Store } from '../src/evidence/store.js';
import { exportDatabaseJsonl, importDatabaseJsonl } from '../src/evidence/export.js';
import { Engine } from '../src/dialogue/turn.js';
import { loadConfig, loadConfigFile } from '../src/core/config.js';
import { createLlmClient, resolveLlmConfig, describeLlm } from '../src/expression/language.js';
import { runDemo, renderTrace } from './demo.js';
import { resolveScopeUserId, round } from '../src/core/util.js';
import { saveWorkMemory, searchWorkMemories } from '../src/memory/work/ledger.js';
import { saveHandoff, getLatestHandoff, buildBootPacket } from '../src/memory/work/handoff.js';

const BOOLEAN_FLAGS = new Set(['json', 'no-llm', 'all', 'force']);

function splitList(raw, sepPattern = /[,，]/) {
  if (!raw) return [];
  return String(raw).split(sepPattern).map((s) => s.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        flags[key] = argv[i + 1];
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function openContext(flags) {
  const cfg = flags.config
    ? loadConfigFile(path.resolve(flags.config))
    : loadConfig();
  if (flags.db) cfg.storage.dbPath = path.resolve(flags.db);
  const llm = flags['no-llm'] ? null : createLlmClient(cfg);
  const store = new Store(cfg.storage.dbPath);
  const rawUserId = flags.user ?? cfg.defaults?.userId ?? 'default';
  const agentId = flags.agent ?? cfg.defaults?.agentId ?? 'default';
  const scopeUserId = resolveScopeUserId(rawUserId, agentId);
  const engine = new Engine({ store, cfg, userId: rawUserId, agentId, llm });
  return { cfg, store, engine, llm, rawUserId, agentId, scopeUserId };
}

function printLlmBanner(cfg, llm) {
  if (llm) {
    console.log(`LLM    ${llm.label} / ${llm.model}（感知与措辞由模型负责，状态仍由确定性代码计算）`);
    return;
  }
  const resolved = resolveLlmConfig(cfg);
  console.log(`LLM    ${describeLlm(resolved)} → 本轮使用规则抽取器`);
  if (resolved.missing.length) {
    console.log(`       配置方法：setx ${resolved.apiKeyEnv} "你的密钥"，或在 config 中填 llm.apiKey`);
  }
}

function printStatus(status) {
  console.log(`用户 ${status.user.user_id}｜轮次 ${status.stats.turns}｜事件 ${status.stats.events}`
    + `｜印象 ${status.stats.impressions}｜核对记录 ${status.stats.audits}｜待核对 ${status.openAudits.length}`);
  console.log(`ASM    ${status.asmText}`);
  console.log(`RM     ${status.relationText}`);
  console.log(`修复   ${status.repairText}`);
  if (status.impressions.length) {
    console.log('印象：');
    for (const imp of status.impressions) {
      console.log(`  - ${imp.dimension}≈${imp.value.toFixed(2)}`
        + ` c=${imp.confidence.toFixed(2)} w=${imp.weight.toFixed(2)}`
        + ` status=${imp.status}${imp.unstable ? ' (unstable)' : ''}`
        + ` 证据=${imp.evidence.length} 反例=${imp.counter.length}`);
    }
  } else {
    console.log('印象：（空）');
  }
  console.log(`常量注入（${status.injection.tokens}/${status.injection.budget} tokens）：`);
  console.log(status.injection.text);
}

function printAudits(store, userId) {
  const open = store.listAudits(userId, { onlyOpen: true });
  if (!open.length) {
    console.log('没有待核对条目。');
    return;
  }
  console.log('待核对条目（三日核对）：');
  for (const audit of open) {
    console.log(`  #${audit.id} ${audit.dimension}≈${audit.value_at_audit.toFixed(2)}`
      + ` c=${audit.confidence_at_audit.toFixed(2)}`);
  }
  console.log('用法：node bin/cli.js audit-resolve <id> <confirm|deny|correct|skip> [--value 0.4] [--note "..."]');
}

function help() {
  console.log(`关系记忆系统 CLI

用法：
  node bin/cli.js demo                       # 跑一遍完整演示（推荐先跑这个）
  node bin/cli.js init                       # 初始化数据库
  node bin/cli.js chat                       # 交互式对话
  node bin/cli.js say "..."                  # 单轮对话
  node bin/cli.js status                     # 查看四模型状态
  node bin/cli.js audit                      # 查看待核对条目
  node bin/cli.js audit-resolve <id> <result> [--value n] [--note text]
  node bin/cli.js archive                    # 把 30 天以上的事件整合成月档/半年档
  node bin/cli.js consolidate [--force]      # 重放—巩固：生成 episode、改写记忆强度
  node bin/cli.js declare <类型>              # 用户声明关系类型：知己/朋友/家人/虚拟恋人/未定义
  node bin/cli.js llm-check                  # 检查 LLM 配置与连通性
  node bin/cli.js agent-create <id> --name <名> [--role <角色>] [--persona <简介>] [--style <a,b>] [--meme <梗>]
  node bin/cli.js agent-list                 # 列出已注册员工
  node bin/cli.js boot [--agent <id>] [--project <项目>] [--tier auto|compact|standard|deep] [--budget <tokens>]
  node bin/cli.js remember <标题> --content <内容> [--kind decision|fact|pitfall|preference|file_map|nav_index] [--project <项目>] [--tags <a,b>] [--supersedes <id>]
  node bin/cli.js recall <查询> [--agent <id>] [--project <项目>] [--kind <类型>] [--all]
  node bin/cli.js handoff-save --goal <目标> --next <下一步> [--project <项目>] [--done <a;b>] [--decisions <a;b>] [--files <a;b>] [--issues <a;b>]
  node bin/cli.js handoff-show [--agent <id>] [--project <项目>]
  node bin/cli.js export --out <file> [--passphrase <secret>]   # 导出 JSONL 备份（可选加密）
  node bin/cli.js import --in <file> [--passphrase <secret>]    # 导入 JSONL 备份（自动识别加密）

通用参数：
  --user <id>        用户 ID（默认取 config.defaults.userId，当前为 boss）
  --agent <id>       员工 ID（默认取 config.defaults.agentId，当前为 hakimi）
  --db <path>        数据库路径（默认 data/relationship-memory.db）
  --config <path>    自定义配置文件
  --json             以 JSON 输出
  --no-llm           强制使用规则抽取器（离线模式）

LLM 配置（任选其一）：
  setx DEEPSEEK_API_KEY "sk-..."       # 默认供应商 deepseek
  setx OPENAI_API_KEY "sk-..."         # 或改 config.llm.provider 为 openai
  本地 Ollama：config.llm.provider = "ollama"，无需密钥
`);
}

async function chat(engine, store, userId, cfg, llm) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  printLlmBanner(cfg, llm);
  console.log('进入交互模式。命令：/status /audit /archive /exit');

  try {
    for (;;) {
      const line = await rl.question('\n你 > ');
      const text = line.trim();
      if (!text) continue;
      if (text === '/exit') break;
      if (text === '/status') {
        printStatus(engine.status());
        continue;
      }
      if (text === '/audit') {
        printAudits(store, userId);
        continue;
      }
      if (text === '/archive') {
        const result = engine.archive();
        console.log(`归档完成：${result.files.length} 个文件，标记 ${result.archivedEvents} 条事件；原文保留。`);
        continue;
      }
      const trace = await engine.turnWithLlm(text);
      console.log(`\nAI > ${trace.response}`);
      if (trace.llm) {
        console.log(`  模式 抽取=${trace.llm.extract} 回复=${trace.llm.reply}`
          + `${trace.llm.extractError ? `（抽取回退：${trace.llm.extractError}）` : ''}`
          + `${trace.llm.replyError ? `（回复回退：${trace.llm.replyError}）` : ''}`);
      }
      console.log(`  ASM ${trace.asmText}`);
      console.log(`  修复 ${trace.repair.before} → ${trace.repair.after}｜注入 ${trace.injection.tokens}/${trace.injection.budget} tokens`);
      if (trace.event) console.log(`  事件 [${trace.event.type}] ${trace.event.summary}`);
      for (const update of trace.impressions) {
        if (update.applied) {
          console.log(`  PM ${update.dimension}: ${update.reason} → ${round(update.value, 2)}`);
        }
      }
      if (trace.retrieval.triggered) {
        console.log(`  记忆命中：${trace.retrieval.results[0].summary}`);
      }
      if (trace.audit.created.length) {
        console.log(`  三日核对：新建 ${trace.audit.created.length} 条，运行 /audit 查看`);
      }
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const cmd = positional.shift() ?? 'help';

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    help();
    return;
  }

  if (cmd === 'demo') {
    runDemo();
    return;
  }

  const { cfg, store, engine, llm, rawUserId, agentId, scopeUserId } = openContext(flags);
  try {
    switch (cmd) {
      case 'init': {
        store.ensureUser(scopeUserId);
        store.ensureRelation(scopeUserId, { initialStock: engine.cfg.rm.initialStock });
        store.ensureRepair(scopeUserId);
        console.log(`数据库就绪：${engine.cfg.storage.dbPath}`);
        console.log(`用户：${rawUserId}｜员工：${agentId}｜作用域：${scopeUserId}（关系类型由用户声明，默认「未定义」）`);
        printLlmBanner(cfg, llm);
        break;
      }
      case 'chat': {
        await chat(engine, store, scopeUserId, cfg, llm);
        break;
      }
      case 'say': {
        const text = flags.text ?? positional.join(' ');
        if (!text) throw new Error('缺少对话文本，例如：node bin/cli.js say "今天有点累"');
        const trace = await engine.turnWithLlm(text);
        if (flags.json) {
          console.log(JSON.stringify(trace, null, 2));
        } else {
          renderTrace(trace);
          if (trace.llm) {
            console.log(`  LLM    抽取=${trace.llm.extract} 回复=${trace.llm.reply}`
              + `${trace.llm.extractError ? `（抽取已回退：${trace.llm.extractError}）` : ''}`
              + `${trace.llm.replyError ? `（回复已回退：${trace.llm.replyError}）` : ''}`);
          }
        }
        break;
      }
      case 'status': {
        const status = engine.status();
        if (flags.json) {
          console.log(JSON.stringify(status, null, 2));
        } else {
          printStatus(status);
          printLlmBanner(cfg, llm);
        }
        break;
      }
      case 'llm-check': {
        if (!llm) {
          const resolved = resolveLlmConfig(cfg);
          console.log(`LLM 未就绪：${describeLlm(resolved)}`);
          if (resolved.missing.length) console.log(`缺少：${resolved.missing.join('、')}`);
          console.log('离线模式仍可用：--no-llm 或直接忽略即可回退规则抽取器。');
          process.exitCode = 1;
          break;
        }
        const result = await llm.ping();
        console.log(`LLM 连通正常：${llm.label} / ${result.model}｜${result.ms}ms｜返回「${result.content}」`);
        break;
      }
      case 'audit': {
        printAudits(store, scopeUserId);
        break;
      }
      case 'audit-resolve': {
        const [idRaw, result] = positional;
        const auditId = Number(idRaw);
        if (!auditId || !result) {
          throw new Error('用法：audit-resolve <id> <confirm|deny|correct|skip>');
        }
        const value = flags.value != null ? Number(flags.value) : undefined;
        const resolved = engine.auditResolve(auditId, result, {
          value,
          note: flags.note ?? null,
        });
        console.log(JSON.stringify(resolved, null, 2));
        break;
      }
      case 'archive': {
        const result = engine.archive();
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      case 'consolidate': {
        const report = engine.consolidate({
          force: Boolean(flags.force),
          trigger: flags.trigger ?? 'cli',
        });
        console.log(JSON.stringify(report, null, 2));
        break;
      }
      case 'declare': {
        const type = positional[0];
        if (!type) throw new Error('用法：declare <知己|朋友|家人|虚拟恋人|未定义>');
        const relation = engine.setDeclaredType(type);
        console.log(`关系类型已由用户声明为：${relation.declaredType}`);
        break;
      }
      case 'agent-create': {
        const id = positional[0] ?? flags.agent;
        if (!id) throw new Error('用法：agent-create <id> --name <name> [--role <role>] [--persona <text>]');
        if (!flags.name) throw new Error('缺少 --name 参数');
        const created = store.upsertAgent({
          agentId: id,
          name: flags.name,
          role: flags.role,
          personaSummary: flags.persona,
          styleTraits: flags.style !== undefined ? splitList(flags.style) : undefined,
          boundaries: flags.boundaries !== undefined ? splitList(flags.boundaries) : undefined,
        });
        const finalAgent = flags.meme
          ? store.addSharedMeme(created.agentId, flags.meme)
          : created;
        if (flags.json) {
          console.log(JSON.stringify(finalAgent, null, 2));
        } else {
          console.log(`员工已保存：${finalAgent.name}（${finalAgent.agentId}｜${finalAgent.role}）`);
          if (finalAgent.personaSummary) console.log(`  简介：${finalAgent.personaSummary}`);
          if (finalAgent.styleTraits.length) console.log(`  风格：${finalAgent.styleTraits.join('、')}`);
          if (finalAgent.sharedMemes.length) console.log(`  共同梗：${finalAgent.sharedMemes.join('、')}`);
        }
        break;
      }
      case 'agent-list': {
        const agents = store.listAgents();
        if (flags.json) {
          console.log(JSON.stringify(agents, null, 2));
        } else if (!agents.length) {
          console.log('暂无已注册员工。');
        } else {
          for (const a of agents) {
            console.log(`- ${a.agentId}｜${a.name}（${a.role}）${a.personaSummary ? `：${a.personaSummary}` : ''}`);
          }
        }
        break;
      }
      case 'boot': {
        const tier = flags.tier ?? 'auto';
        if (!['auto', 'compact', 'standard', 'deep'].includes(tier)) {
          throw new Error(`无效 --tier 参数：${tier}（支持 auto|compact|standard|deep）`);
        }
        const tokenBudget = flags.budget != null ? Number(flags.budget) : undefined;
        if (tokenBudget !== undefined && (!Number.isFinite(tokenBudget) || tokenBudget <= 0)) {
          throw new Error('无效 --budget 参数：必须为正数');
        }
        const packet = buildBootPacket({
          store,
          cfg,
          agentId,
          userId: rawUserId,
          project: flags.project ?? 'global',
          tokenBudget,
          tier,
        });
        if (flags.json) {
          console.log(JSON.stringify(packet, null, 2));
        } else {
          console.log(`启动卡（${packet.tokens}/${packet.budget} tokens, tier=${packet.resolvedTier}）：`);
          console.log(packet.text);
        }
        break;
      }
      case 'remember': {
        const title = positional.join(' ') || flags.title;
        if (!title) throw new Error('用法：remember <title> --content <text> [--kind fact] [--project global]');
        if (!flags.content) throw new Error('缺少 --content 参数');
        const mem = saveWorkMemory(store, {
          agentId,
          userId: rawUserId,
          project: flags.project ?? 'global',
          kind: flags.kind ?? 'fact',
          title,
          content: flags.content,
          tags: splitList(flags.tags),
          importance: flags.importance != null ? Number(flags.importance) : 0.5,
          supersedesId: flags.supersedes != null ? Number(flags.supersedes) : null,
        });
        if (flags.json) {
          console.log(JSON.stringify(mem, null, 2));
        } else {
          console.log(`已记录工作记忆 #${mem.id} [${mem.kind}] ${mem.title}（project=${mem.project}, importance=${mem.importance}）`);
        }
        break;
      }
      case 'recall': {
        const query = positional.join(' ') || flags.query || '';
        const hits = searchWorkMemories(store, {
          agentId,
          userId: rawUserId,
          query,
          project: flags.project ?? null,
          kind: flags.kind ?? null,
          includeSuperseded: Boolean(flags.all),
          limit: flags.limit != null ? Number(flags.limit) : 5,
        });
        if (flags.json) {
          console.log(JSON.stringify(hits, null, 2));
        } else if (!hits.length) {
          console.log('未找到匹配的工作记忆。');
        } else {
          for (const h of hits) {
            console.log(`- #${h.id} [${h.kind}/${h.status}] (${h.score}) ${h.title}：${h.content}`);
          }
        }
        break;
      }
      case 'handoff-save': {
        if (!flags.goal) throw new Error('缺少 --goal 参数');
        if (!flags.next) throw new Error('缺少 --next 参数');
        const handoff = saveHandoff(store, {
          agentId,
          userId: rawUserId,
          project: flags.project ?? 'global',
          goal: flags.goal,
          nextStep: flags.next,
          completed: splitList(flags.done, /[;；]/),
          decisions: splitList(flags.decisions, /[;；]/),
          touchedFiles: splitList(flags.files, /[;；]/),
          openIssues: splitList(flags.issues, /[;；]/),
        });
        if (flags.json) {
          console.log(JSON.stringify(handoff, null, 2));
        } else {
          console.log(`交接已保存 #${handoff.id}（agent=${handoff.agentId}, project=${handoff.project}）`);
          console.log(`  目标：${handoff.goal}`);
          console.log(`  下一步：${handoff.nextStep}`);
        }
        break;
      }
      case 'handoff-show': {
        const handoff = getLatestHandoff(store, {
          agentId,
          userId: rawUserId,
          project: flags.project ?? 'global',
        });
        if (flags.json) {
          console.log(JSON.stringify(handoff, null, 2));
        } else if (!handoff) {
          console.log('当前没有未关闭的交接记录。');
        } else {
          console.log(`交接 #${handoff.id} [${handoff.status}]（${handoff.agentId} / ${handoff.project}）`);
          console.log(`  目标：${handoff.goal}`);
          console.log(`  下一步：${handoff.nextStep}`);
          if (handoff.completed.length) console.log(`  已完成：${handoff.completed.join('；')}`);
          if (handoff.decisions.length) console.log(`  决策：${handoff.decisions.join('；')}`);
          if (handoff.touchedFiles.length) console.log(`  文件：${handoff.touchedFiles.join('、')}`);
          if (handoff.openIssues.length) console.log(`  未决：${handoff.openIssues.join('；')}`);
        }
        break;
      }
      case 'export': {
        if (!flags.out) throw new Error('用法：export --out <file> [--passphrase <secret>]');
        const outPath = path.resolve(flags.out);
        const result = exportDatabaseJsonl(store, outPath, {
          passphrase: flags.passphrase ?? null,
        });
        if (flags.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`已导出数据库至 ${result.outPath}（共 ${result.totalRows} 行，加密=${result.encrypted ? '是' : '否'}）`);
        }
        break;
      }
      case 'import': {
        if (!flags.in) throw new Error('用法：import --in <file> [--passphrase <secret>]');
        const inPath = path.resolve(flags.in);
        const result = importDatabaseJsonl(store, inPath, {
          passphrase: flags.passphrase ?? null,
        });
        if (flags.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`已导入备份 ${result.inPath}（共 ${result.totalRows} 行，加密=${result.encrypted ? '是' : '否'}）`);
        }
        break;
      }
      default:
        console.error(`未知命令：${cmd}`);
        help();
        process.exitCode = 1;
    }
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
