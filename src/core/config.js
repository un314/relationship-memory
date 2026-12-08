import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function deepMerge(base, override) {
  if (!isPlainObject(override)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function loadConfig(overrides = {}) {
  const defaultPath = path.join(PROJECT_ROOT, 'config', 'default.json');
  const base = JSON.parse(fs.readFileSync(defaultPath, 'utf8'));
  const merged = deepMerge(base, overrides);

  if (!overrides.storage?.dbPath) {
    merged.storage.dbPath = path.resolve(PROJECT_ROOT, merged.storage.dbPath);
  } else {
    merged.storage.dbPath = path.resolve(PROJECT_ROOT, merged.storage.dbPath);
  }
  if (!path.isAbsolute(merged.storage.archiveDir)) {
    merged.storage.archiveDir = path.resolve(PROJECT_ROOT, merged.storage.archiveDir);
  }
  return merged;
}

export function loadConfigFile(filePath, overrides = {}) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return loadConfig(deepMerge(parsed, overrides));
}
