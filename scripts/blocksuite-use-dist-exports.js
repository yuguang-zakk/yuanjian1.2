const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const packagesRoot = path.join(root, 'vendor', 'blocksuite', 'packages');

function walk(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && entry.name === 'package.json') {
      out.push(full);
    }
  }
}

const packageFiles = [];
walk(packagesRoot, packageFiles);

let touched = 0;

for (const file of packageFiles) {
  const raw = fs.readFileSync(file, 'utf8');
  let json;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    console.warn(`[blocksuite-use-dist-exports] Skipped invalid JSON: ${file}`);
    continue;
  }

  const publishConfig = json.publishConfig;
  if (!publishConfig || !publishConfig.exports) continue;

  const next = { ...json };
  let changed = false;

  if (JSON.stringify(next.exports) !== JSON.stringify(publishConfig.exports)) {
    next.exports = publishConfig.exports;
    changed = true;
  }
  if (publishConfig.main && next.main !== publishConfig.main) {
    next.main = publishConfig.main;
    changed = true;
  }
  if (publishConfig.types && next.types !== publishConfig.types) {
    next.types = publishConfig.types;
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
    touched += 1;
  }
}

console.log(
  `[blocksuite-use-dist-exports] Updated ${touched} package.json files`
);
