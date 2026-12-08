import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('缺少项目根目录');

const mapping = {
  'src/asm.js': 'src/state/asm.js',
  'src/pm.js': 'src/state/pm.js',
  'src/rm.js': 'src/state/rm.js',
  'src/tma.js': 'src/state/tma.js',
  'src/calibration.js': 'src/state/calibration.js',
  'src/engine.js': 'src/dialogue/engine.js',
  'src/extract.js': 'src/dialogue/extract.js',
  'src/perception.js': 'src/dialogue/perception.js',
  'src/llm.js': 'src/dialogue/llm.js',
  'src/retrieval.js': 'src/dialogue/retrieval.js',
  'src/repair.js': 'src/dialogue/repair.js',
  'src/consolidate.js': 'src/memory/consolidate.js',
  'src/db.js': 'src/storage/db.js',
  'src/server.js': 'src/server/panel.js',
  'src/config.js': 'src/core/config.js',
  'src/util.js': 'src/core/util.js',
  'src/demo.js': 'bin/demo.js',
};

const mapAbs = new Map(Object.entries(mapping).map(([oldPath, newPath]) => [
  path.resolve(root, oldPath),
  path.resolve(root, newPath),
]));

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = [
  ...walk(path.join(root, 'src')),
  ...walk(path.join(root, 'bin')),
  ...walk(path.join(root, 'test')),
];

let changedFiles = 0;

for (const file of files) {
  const absolute = path.resolve(file);
  const newFile = mapAbs.get(absolute) ?? absolute;
  const oldDir = path.dirname(absolute);
  const newDir = path.dirname(newFile);
  const original = fs.readFileSync(file, 'utf8');

  const rewrite = (text, regex) => text.replace(regex, (whole, prefix, specifier, suffix) => {
    const target = path.resolve(oldDir, specifier);
    const newTarget = mapAbs.get(target) ?? target;
    if (newFile === absolute && newTarget === target) return whole;
    let next = path.relative(newDir, newTarget).split(path.sep).join('/');
    if (!next.startsWith('.')) next = `./${next}`;
    return `${prefix}${next}${suffix}`;
  });

  let next = rewrite(original, /(from\s+')(\.[^']+)(')/g);
  next = rewrite(next, /(import\s*\(\s*')(\.[^']+)(')/g);
  next = rewrite(next, /(import\s+')(\.[^']+)(')/g);

  if (next !== original) {
    fs.writeFileSync(file, next);
    changedFiles += 1;
    console.log(`rewritten ${path.relative(root, file)}`);
  }
}

console.log(`done: ${changedFiles} files`);
