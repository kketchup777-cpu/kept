/**
 * Gate: src/core is pure. It imports only other src/core modules (no Forge, no node:, no
 * packages), never reads a clock or randomness, and uses erasable TypeScript only (no enum,
 * namespace or parameter properties) so Node's type stripping runs it unchanged.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const coreDir = join(import.meta.dirname, '..', 'src', 'core');
const files = readdirSync(coreDir).filter((f) => f.endsWith('.ts'));
const findings: string[] = [];

const rules: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bDate\.now\s*\(/, reason: 'reads the clock (Date.now)' },
  { pattern: /\bnew\s+Date\s*\(\s*\)/, reason: 'reads the clock (new Date())' },
  { pattern: /\bMath\.random\s*\(/, reason: 'uses randomness' },
  { pattern: /\bperformance\.now\s*\(/, reason: 'reads the clock (performance.now)' },
  { pattern: /\bprocess\./, reason: 'touches process' },
  { pattern: /\brequire\s*\(/, reason: 'uses require' },
  { pattern: /\bfetch\s*\(/, reason: 'performs I/O (fetch)' },
  { pattern: /\bimport\s*\(/, reason: 'dynamic import' },
  { pattern: /^\s*(export\s+)?(const\s+)?enum\s/m, reason: 'enum (not erasable)' },
  { pattern: /^\s*(export\s+)?(declare\s+)?namespace\s/m, reason: 'namespace (not erasable)' },
  { pattern: /constructor\s*\([^)]*\b(public|private|protected|readonly)\s/, reason: 'parameter property (not erasable)' },
];

for (const file of files) {
  const source = readFileSync(join(coreDir, file), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const m of code.matchAll(/\bfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('./') || spec.slice(2).includes('/')) findings.push(`${file}: imports "${spec}" (core may import only ./<core module>)`);
    else if (/\.(ts|js)$/.test(spec)) findings.push(`${file}: import "${spec}" must be extensionless (Forge bundler)`);
  }
  for (const { pattern, reason } of rules) if (pattern.test(code)) findings.push(`${file}: ${reason}`);
}

if (files.length === 0) findings.push('src/core has no modules');
if (findings.length > 0) {
  for (const f of findings) console.error(`IMPURE ${f}`);
  console.error(`\nFAIL: ${findings.length} purity finding(s)`);
  process.exit(1);
}
console.log(`OK: ${files.length} core module(s) are pure (no I/O, no clock, no randomness, erasable TS only)`);
