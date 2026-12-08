#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { Store } from '../src/evidence/store.js';
import { PROJECT_ROOT, loadConfig, loadConfigFile } from '../src/core/config.js';
import { startStdioServer } from '../src/mcp/server.js';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    }
  }
  return flags;
}

const flags = parseArgs(process.argv.slice(2));
const cfg = flags.config
  ? loadConfigFile(path.resolve(flags.config))
  : loadConfig();

if (flags.db) {
  cfg.storage.dbPath = flags.db === ':memory:' ? ':memory:' : path.resolve(flags.db);
} else if (cfg.storage.dbPath !== ':memory:' && !path.isAbsolute(cfg.storage.dbPath)) {
  cfg.storage.dbPath = path.resolve(PROJECT_ROOT, cfg.storage.dbPath);
}

const store = new Store(cfg.storage.dbPath);
let closed = false;

function shutdown(exitCode = null) {
  if (closed) return;
  closed = true;
  server.close();
  try {
    store.close();
  } catch {
    // Ignore double-close errors during shutdown
  }
  if (exitCode !== null) {
    process.exit(exitCode);
  }
}

const server = startStdioServer({
  store,
  cfg,
  input: process.stdin,
  output: process.stdout,
  onEnd: () => shutdown(null),
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
