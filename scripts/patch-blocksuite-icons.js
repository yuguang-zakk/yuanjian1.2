const fs = require('node:fs');
const path = require('node:path');

const root = process.cwd();
const base = path.join(root, 'node_modules', '@blocksuite', 'icons', 'dist');
const files = {
  mjs: path.join(base, 'lit.mjs'),
  cjs: path.join(base, 'lit.js'),
  dts: path.join(base, 'lit.d.ts'),
};

const aliasName = 'CheckBoxCkeckSolidIcon';
const canonicalName = 'CheckBoxCheckSolidIcon';

function patchFile(filePath, applyPatch) {
  if (!fs.existsSync(filePath)) {
    console.warn(`[patch-blocksuite-icons] Missing: ${filePath}`);
    return false;
  }

  const original = fs.readFileSync(filePath, 'utf8');
  if (original.includes(aliasName)) return false;

  const next = applyPatch(original);
  if (next === original) {
    console.warn(`[patch-blocksuite-icons] Pattern not found in ${filePath}`);
    return false;
  }

  fs.writeFileSync(filePath, next, 'utf8');
  return true;
}

let touched = false;

touched =
  patchFile(files.mjs, (src) =>
    src.replace(
      `${canonicalName},\n`,
      `${canonicalName},\n  CheckBoxCheckSolid as ${aliasName},\n`
    )
  ) || touched;

touched =
  patchFile(files.cjs, (src) =>
    src.replace(
      `exports.${canonicalName} = CheckBoxCheckSolid;\n`,
      `exports.${canonicalName} = CheckBoxCheckSolid;\nexports.${aliasName} = CheckBoxCheckSolid;\n`
    )
  ) || touched;

touched =
  patchFile(files.dts, (src) => {
    const newline = src.includes('\r\n') ? '\r\n' : '\n';
    const block = new RegExp(
      `(export declare const ${canonicalName}:[\\s\\S]*?TemplateResult<1>;\\r?\\n)`,
      'm'
    );

    if (!block.test(src)) return src;
    return src.replace(
      block,
      `$1${newline}export declare const ${aliasName}: typeof ${canonicalName};${newline}`
    );
  }) || touched;

if (touched) {
  console.log('[patch-blocksuite-icons] Applied alias for typo export');
}
