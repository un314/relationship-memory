import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const EXPORT_TABLES = [
  'users',
  'agents',
  'agent_traits',
  'turns',
  'events',
  'event_obs',
  'impressions',
  'asm_state',
  'relation',
  'repair_state',
  'audits',
  'episodes',
  'consolidation_runs',
  'engram_strength',
  'neuron_state',
  'work_memories',
  'handoffs',
];

const ALLOWED_TABLES = new Set(EXPORT_TABLES);
const ENCRYPTED_FORMAT_ALG = 'aes-256-gcm';
const ENCRYPTED_FORMAT_KDF = 'scrypt';

function encryptPayload(plaintext, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(passphrase), salt, 32);
  const cipher = crypto.createCipheriv(ENCRYPTED_FORMAT_ALG, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(plaintext, 'utf8')),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return JSON.stringify({
    encrypted: true,
    version: 1,
    alg: ENCRYPTED_FORMAT_ALG,
    kdf: ENCRYPTED_FORMAT_KDF,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    data: ciphertext.toString('base64'),
  });
}

function decryptPayload(envelope, passphrase) {
  if (!passphrase) {
    throw new Error('Encrypted backup requires a passphrase');
  }
  if (envelope.alg !== ENCRYPTED_FORMAT_ALG || envelope.kdf !== ENCRYPTED_FORMAT_KDF) {
    throw new Error(`Unsupported encryption parameters: ${envelope.alg}/${envelope.kdf}`);
  }
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.data, 'base64');
  const key = crypto.scryptSync(String(passphrase), salt, 32);
  const decipher = crypto.createDecipheriv(ENCRYPTED_FORMAT_ALG, key, iv);
  decipher.setAuthTag(authTag);
  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch (err) {
    throw new Error(`Failed to decrypt backup (invalid passphrase or corrupted data): ${err.message}`);
  }
}

function existingTables(db) {
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all();
  return new Set(rows.map((r) => r.name));
}

function tableColumns(db, table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new Error(`Disallowed table: ${table}`);
  }
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all();
  return new Set(rows.map((r) => r.name));
}

export function exportDatabaseJsonl(store, outPath, { passphrase = null } = {}) {
  const db = store.db;
  const present = existingTables(db);
  const exportedAt = new Date().toISOString();
  const lines = [
    JSON.stringify({ meta: { version: 1, exportedAt } }),
  ];
  const counts = {};
  let totalRows = 0;

  for (const table of EXPORT_TABLES) {
    if (!present.has(table)) {
      counts[table] = 0;
      continue;
    }
    const rows = db.prepare(`SELECT * FROM "${table}"`).all();
    counts[table] = rows.length;
    totalRows += rows.length;
    for (const row of rows) {
      lines.push(JSON.stringify({ table, row: { ...row } }));
    }
  }

  const plaintext = `${lines.join('\n')}\n`;
  const hasPassphrase = typeof passphrase === 'string' && passphrase.length > 0;
  const output = hasPassphrase ? encryptPayload(plaintext, passphrase) : plaintext;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, output, 'utf8');

  return {
    outPath,
    encrypted: hasPassphrase,
    exportedAt,
    counts,
    totalRows,
  };
}

export function importDatabaseJsonl(store, inPath, { passphrase = null } = {}) {
  const raw = fs.readFileSync(inPath, 'utf8');
  const trimmed = raw.trim();
  let payload = raw;
  let encrypted = false;

  if (trimmed.startsWith('{') && !trimmed.includes('\n')) {
    let maybeEnvelope = null;
    try {
      maybeEnvelope = JSON.parse(trimmed);
    } catch {
      maybeEnvelope = null;
    }
    if (maybeEnvelope && maybeEnvelope.encrypted === true) {
      encrypted = true;
      payload = decryptPayload(maybeEnvelope, passphrase);
    }
  }

  if (!encrypted && passphrase) {
    throw new Error('Passphrase provided, but input file is not an encrypted backup');
  }

  const lines = payload
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (!lines.length) {
    throw new Error('Empty JSONL backup file');
  }

  const header = JSON.parse(lines[0]);
  if (!header || !header.meta || header.meta.version !== 1) {
    throw new Error('Invalid JSONL backup header (expected meta.version === 1)');
  }

  const db = store.db;
  const present = existingTables(db);
  const colCache = new Map();
  const counts = {};
  let totalRows = 0;
  let touchedWorkMemories = false;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 1; i < lines.length; i += 1) {
      const record = JSON.parse(lines[i]);
      if (!record || typeof record.table !== 'string' || !record.row || typeof record.row !== 'object') {
        throw new Error(`Malformed JSONL record at line ${i + 1}`);
      }
      const { table, row } = record;
      if (!ALLOWED_TABLES.has(table) || !present.has(table)) {
        continue;
      }

      let validCols = colCache.get(table);
      if (!validCols) {
        validCols = tableColumns(db, table);
        colCache.set(table, validCols);
      }

      const cols = Object.keys(row).filter((col) => validCols.has(col));
      if (!cols.length) continue;

      const colSql = cols.map((c) => `"${c}"`).join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const values = cols.map((c) => row[c]);

      db.prepare(
        `INSERT OR REPLACE INTO "${table}" (${colSql}) VALUES (${placeholders})`
      ).run(...values);

      counts[table] = (counts[table] ?? 0) + 1;
      totalRows += 1;
      if (table === 'work_memories') touchedWorkMemories = true;
    }

    if (touchedWorkMemories && present.has('work_memories_fts')) {
      db.exec("INSERT INTO work_memories_fts(work_memories_fts) VALUES ('rebuild');");
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    inPath,
    encrypted,
    importedAt: new Date().toISOString(),
    meta: header.meta,
    counts,
    totalRows,
  };
}
