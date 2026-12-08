#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/evidence/store.js';
import { PROJECT_ROOT, loadConfig } from '../src/core/config.js';
import { Engine } from '../src/dialogue/turn.js';

const BOOLEAN_FLAGS = new Set([
  'force',
  'skip-backup',
  'skip-consolidate',
  'json',
  'help',
]);

const BACKUP_NAME_RE = /^relationship-memory-(\d{8}-\d{6})(?:-(\d+))?\.db$/;

export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (!token.startsWith('--')) continue;

    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const val = token.slice(eqIdx + 1);
      flags[key] = BOOLEAN_FLAGS.has(key) ? val !== 'false' && val !== '0' : val;
      continue;
    }

    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`Missing value for option --${key}`);
    }
    flags[key] = next;
    i += 1;
  }
  return flags;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatBackupTimestamp(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

function parseScopeUserId(scopedUserId) {
  const raw = String(scopedUserId ?? '');
  if (raw.startsWith('agent:')) {
    const sep = raw.indexOf('::', 6);
    if (sep > 6) {
      return {
        agentId: raw.slice(6, sep),
        userId: raw.slice(sep + 2),
      };
    }
  }
  return {
    agentId: 'default',
    userId: raw || 'default',
  };
}

function tableExists(db, tableName) {
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(tableName);
  return Boolean(row?.ok);
}

function resolveUniqueBackupPath(backupDir, now = new Date()) {
  const stamp = formatBackupTimestamp(now);
  const primary = path.join(backupDir, `relationship-memory-${stamp}.db`);
  if (!fs.existsSync(primary)) return primary;

  for (let seq = 1; seq <= 999; seq += 1) {
    const candidate = path.join(
      backupDir,
      `relationship-memory-${stamp}-${String(seq).padStart(2, '0')}.db`,
    );
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Unable to allocate unique backup filename in ${backupDir}`);
}

function compareBackupNames(a, b) {
  const ma = BACKUP_NAME_RE.exec(a);
  const mb = BACKUP_NAME_RE.exec(b);
  if (ma && mb) {
    if (ma[1] !== mb[1]) return ma[1].localeCompare(mb[1]);
    return Number(ma[2] ?? 0) - Number(mb[2] ?? 0);
  }
  return a.localeCompare(b);
}

function pruneOldBackups(backupDir, keep) {
  const entries = fs.readdirSync(backupDir, { withFileTypes: true });
  const backups = entries
    .filter((entry) => entry.isFile() && BACKUP_NAME_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareBackupNames);

  const excess = Math.max(0, backups.length - keep);
  const toDelete = backups.slice(0, excess);
  const retained = backups.slice(excess);

  for (const name of toDelete) {
    fs.unlinkSync(path.join(backupDir, name));
  }
  return { prunedFiles: toDelete, retainedFiles: retained };
}

function checkIntegrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  const messages = rows.map((row) => String(row?.integrity_check ?? ''));
  const ok = messages.length === 1 && messages[0].toLowerCase() === 'ok';
  if (!ok) {
    throw new Error(`SQLite integrity_check failed: ${messages.join('; ') || 'unknown error'}`);
  }
  return 'ok';
}

function collectHealthStats(db, dbPath) {
  const dbSizeBytes = dbPath === ':memory:' || !fs.existsSync(dbPath)
    ? 0
    : fs.statSync(dbPath).size;
  const events = Number(db.prepare('SELECT COUNT(*) AS n FROM events').get().n);
  const openHandoffs = tableExists(db, 'handoffs')
    ? Number(db.prepare("SELECT COUNT(*) AS n FROM handoffs WHERE status = 'open'").get().n)
    : 0;
  const workMemories = tableExists(db, 'work_memories')
    ? Number(db.prepare('SELECT COUNT(*) AS n FROM work_memories').get().n)
    : null;
  const episodes = tableExists(db, 'episodes')
    ? Number(db.prepare('SELECT COUNT(*) AS n FROM episodes').get().n)
    : 0;
  const users = Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n);

  return {
    dbPath,
    dbSizeBytes,
    events,
    openHandoffs,
    workMemories,
    episodes,
    users,
  };
}

function listDistinctSubjects(db) {
  const rows = db.prepare(`
    SELECT user_id FROM users
    UNION
    SELECT DISTINCT user_id FROM events
    ORDER BY user_id ASC
  `).all();
  return rows.map((row) => String(row.user_id));
}

export function runNightlyMaintenance(options = {}) {
  const startedAt = options.now instanceof Date ? options.now : new Date();
  const cfg = options.cfg ?? loadConfig();

  const dbPath = options.dbPath
    ? (options.dbPath === ':memory:' ? ':memory:' : path.resolve(options.dbPath))
    : path.resolve(PROJECT_ROOT, cfg.storage?.dbPath ?? 'data/relationship-memory.db');

  const backupDir = options.backupDir
    ? path.resolve(options.backupDir)
    : path.join(
      dbPath === ':memory:' ? path.join(PROJECT_ROOT, 'data') : path.dirname(dbPath),
      'backups',
    );

  const keep = options.keep === undefined ? 14 : Number(options.keep);
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error(`Invalid --keep value "${options.keep}": expected a positive integer`);
  }

  const force = Boolean(options.force);
  const skipBackup = Boolean(options.skipBackup);
  const skipConsolidate = Boolean(options.skipConsolidate);

  const store = new Store(dbPath);
  try {
    // 1. Integrity check
    const integrityCheck = checkIntegrity(store.db);

    // 2. Hot backup via VACUUM INTO + rolling pruning
    let backup;
    if (skipBackup) {
      backup = { skipped: true };
    } else {
      fs.mkdirSync(backupDir, { recursive: true });
      const backupPath = resolveUniqueBackupPath(backupDir, startedAt);
      const escapedPath = backupPath.replace(/'/g, "''");
      store.db.exec(`VACUUM INTO '${escapedPath}'`);

      if (!fs.existsSync(backupPath)) {
        throw new Error(`Backup verification failed: file not created at ${backupPath}`);
      }
      const backupSizeBytes = fs.statSync(backupPath).size;
      if (backupSizeBytes <= 0) {
        throw new Error(`Backup verification failed: empty backup file at ${backupPath}`);
      }

      const { prunedFiles, retainedFiles } = pruneOldBackups(backupDir, keep);
      backup = {
        skipped: false,
        path: backupPath,
        filename: path.basename(backupPath),
        sizeBytes: backupSizeBytes,
        keep,
        prunedCount: prunedFiles.length,
        prunedFiles,
        retainedCount: retainedFiles.length,
      };
    }

    // 3. Offline sleep_consolidate across all distinct subjects (0 cloud tokens)
    let consolidation;
    if (skipConsolidate) {
      consolidation = { skipped: true };
    } else {
      const subjects = listDistinctSubjects(store.db);
      const results = [];
      let consolidatedCount = 0;
      let skippedCount = 0;

      for (const scopeUserId of subjects) {
        const { agentId, userId } = parseScopeUserId(scopeUserId);
        const engine = new Engine({ store, cfg, agentId, userId, llm: null });
        const report = engine.consolidate({
          force,
          trigger: 'nightly',
          now: startedAt,
        });

        if (report.skipped) {
          skippedCount += 1;
        } else {
          consolidatedCount += 1;
        }

        results.push({
          scopeUserId,
          agentId,
          userId,
          skipped: Boolean(report.skipped),
          reason: report.reason ?? null,
          runId: report.runId ?? null,
          debt: report.debt ?? null,
          eventsIn: report.eventsIn ?? 0,
          episodesOut: report.episodes?.length ?? 0,
          replayed: report.replayed ?? 0,
          strengthGained: report.strengthGained ?? 0,
          strengthDecayed: report.strengthDecayed ?? 0,
        });
      }

      consolidation = {
        skipped: false,
        force,
        subjectsCount: subjects.length,
        consolidatedCount,
        skippedCount,
        subjects: results,
      };
    }

    // 4. DB health stats
    const health = collectHealthStats(store.db, dbPath);

    return {
      ok: true,
      ranAt: startedAt.toISOString(),
      dbPath,
      integrityCheck,
      backup,
      consolidation,
      health,
    };
  } finally {
    try {
      store.close();
    } catch {
      // Ignore close errors if initialization failed partially
    }
  }
}

function formatSummary(result) {
  const lines = [
    `[nightly-maintenance] ${result.ranAt}`,
    `  DB        : ${result.dbPath} (integrity=${result.integrityCheck})`,
  ];

  if (result.backup.skipped) {
    lines.push('  Backup    : skipped');
  } else {
    lines.push(
      `  Backup    : ${result.backup.path} (${result.backup.sizeBytes} bytes, `
      + `retained=${result.backup.retainedCount}/${result.backup.keep}, pruned=${result.backup.prunedCount})`,
    );
  }

  if (result.consolidation.skipped) {
    lines.push('  Consolidate: skipped');
  } else {
    const c = result.consolidation;
    lines.push(
      `  Consolidate: subjects=${c.subjectsCount}, ran=${c.consolidatedCount}, `
      + `skipped=${c.skippedCount}, force=${c.force}`,
    );
    for (const s of c.subjects) {
      if (s.skipped) {
        lines.push(`    - ${s.scopeUserId}: skipped (${s.reason}, debt=${s.debt})`);
      } else {
        lines.push(
          `    - ${s.scopeUserId}: run #${s.runId}, events=${s.eventsIn}, `
          + `episodes=${s.episodesOut}, replayed=${s.replayed}`,
        );
      }
    }
  }

  const h = result.health;
  const workMemText = h.workMemories === null ? 'n/a' : String(h.workMemories);
  lines.push(
    `  Health    : size=${h.dbSizeBytes} bytes, users=${h.users}, events=${h.events}, `
    + `episodes=${h.episodes}, openHandoffs=${h.openHandoffs}, workMemories=${workMemText}`,
  );
  return lines.join('\n');
}

function printHelp() {
  console.log([
    'Usage: node bin/nightly-maintenance.js [options]',
    '',
    'Options:',
    '  --db <path>          SQLite DB path (default: ./data/relationship-memory.db)',
    '  --backup-dir <dir>   Backup directory (default: <db-dir>/backups)',
    '  --keep <int>         Rolling snapshot retention count (default: 14)',
    '  --force              Force sleep consolidation even below debt threshold',
    '  --skip-backup        Skip VACUUM INTO hot backup and pruning',
    '  --skip-consolidate   Skip sleep_consolidate across subjects',
    '  --json               Output structured JSON summary',
    '  --help, -h           Show this help message',
  ].join('\n'));
}

function main() {
  let flags = {};
  try {
    flags = parseArgs(process.argv.slice(2));
    if (flags.help) {
      printHelp();
      return;
    }

    const result = runNightlyMaintenance({
      dbPath: flags.db,
      backupDir: flags['backup-dir'],
      keep: flags.keep,
      force: Boolean(flags.force),
      skipBackup: Boolean(flags['skip-backup']),
      skipConsolidate: Boolean(flags['skip-consolidate']),
    });

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatSummary(result));
    }
  } catch (err) {
    const message = err?.message ?? String(err);
    if (flags.json) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`[nightly-maintenance] Error: ${message}`);
    }
    process.exitCode = 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  main();
}
