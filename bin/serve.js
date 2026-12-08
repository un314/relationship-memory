#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { Store } from '../src/evidence/store.js';
import { loadConfig, loadConfigFile } from '../src/core/config.js';
import { createLlmClient, resolveLlmConfig, describeLlm } from '../src/expression/language.js';
import { createPanelServer } from '../src/panel/http.js';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--no-llm') {
      flags['no-llm'] = true;
    } else if (token.startsWith('--')) {
      flags[token.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return flags;
}

const flags = parseArgs(process.argv.slice(2));
const cfg = flags.config ? loadConfigFile(path.resolve(flags.config)) : loadConfig();
if (flags.db) cfg.storage.dbPath = path.resolve(flags.db);

const llm = flags['no-llm'] ? null : createLlmClient(cfg);
const store = new Store(cfg.storage.dbPath);
const server = createPanelServer({ store, cfg, llm, defaultUser: flags.user ?? 'default' });

const port = Number(flags.port ?? 4317);
const host = flags.host ?? '127.0.0.1';
const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/`;

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${port} 已被占用，可换一个：node bin/serve.js --port 4318`);
  } else {
    console.error(`服务启动失败：${error.message}`);
  }
  process.exitCode = 1;
});

server.listen(port, host, () => {
  const resolved = resolveLlmConfig(cfg);
  console.log('关系记忆系统 · 可视化面板');
  console.log(`地址   ${url}`);
  console.log(`数据库 ${cfg.storage.dbPath}`);
  console.log(`用户   ${flags.user ?? 'default'}（可在页面右上角切换）`);
  console.log(`LLM    ${llm ? `${llm.label} / ${llm.model}（感知与措辞由模型负责，状态仍由确定性代码计算）` : `${describeLlm(resolved)} → 使用规则抽取器`}`);
  if (!llm && resolved.missing.length) {
    console.log(`       配置方法：setx ${resolved.apiKeyEnv} "你的密钥"，然后重开终端`);
  }
  console.log('按 Ctrl+C 停止服务');
});

function shutdown() {
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
