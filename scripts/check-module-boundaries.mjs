import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MODULES_DIR = path.join(ROOT_DIR, 'apps', 'web', 'src', 'modules');

const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function getModuleName(absPath) {
  const rel = path.relative(MODULES_DIR, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep).filter(Boolean);
  return parts[0] || null;
}

function extractImportSpecifiers(code) {
  const specs = [];
  // Strip single-line and multi-line comments so commented text isn't flagged
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  const patterns = [
    /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const re of patterns) {
    let match;
    while ((match = re.exec(stripped)) !== null) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

function resolveTargetModule(sourceFile, specifier) {
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(sourceFile), specifier);
    return getModuleName(resolved);
  }
  const normalized = specifier.replace(/\\/g, '/');
  const idx = normalized.indexOf('/modules/');
  if (idx !== -1) {
    const rest = normalized.slice(idx + '/modules/'.length);
    return rest.split('/')[0] || null;
  }
  if (normalized.startsWith('modules/')) {
    return normalized.slice('modules/'.length).split('/')[0] || null;
  }
  return null;
}

function main() {
  if (!fs.existsSync(MODULES_DIR)) {
    console.log('[check-module-boundaries] apps/web/src/modules does not exist yet — 0 violations.');
    process.exit(0);
  }

  const files = walkFiles(MODULES_DIR);
  const violations = [];

  for (const file of files) {
    const ownerModule = getModuleName(file);
    if (!ownerModule) continue;
    const code = fs.readFileSync(file, 'utf8');
    const specs = extractImportSpecifiers(code);
    for (const spec of specs) {
      const targetModule = resolveTargetModule(file, spec);
      if (targetModule && targetModule !== ownerModule) {
        violations.push({
          file: path.relative(ROOT_DIR, file).replace(/\\/g, '/'),
          ownerModule,
          targetModule,
          specifier: spec,
        });
      }
    }
  }

  if (violations.length > 0) {
    console.error(`\n[check-module-boundaries] FAILED: Found ${violations.length} cross-module import(s):\n`);
    for (const v of violations) {
      console.error(`  - ${v.file}: module '${v.ownerModule}' imports '${v.specifier}' (belongs to '${v.targetModule}')`);
    }
    console.error('\nShared contracts must live in @limra/shared or apps/web/src/core/.\n');
    process.exit(1);
  }

  console.log(`[check-module-boundaries] OK: Checked ${files.length} file(s) across apps/web/src/modules/* — 0 cross-module imports.`);
}

main();
