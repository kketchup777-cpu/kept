/**
 * Gate: `tsc --noEmit -p tsconfig.check.json` (strict, erasable syntax only).
 * Node's type stripping erases annotations without checking them; this is the type check.
 * SKIP only when no TypeScript compiler is installed.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dirname, '..');
const tsc = [process.env.TSC_BIN, join(repoRoot, 'node_modules', '.bin', 'tsc')].find((c): c is string => !!c && existsSync(c));
if (!tsc) {
  console.log('SKIP: no TypeScript compiler found (run npm install or set TSC_BIN)');
  process.exit(0);
}
try {
  execFileSync(tsc, ['--noEmit', '-p', 'tsconfig.check.json'], { cwd: repoRoot, stdio: 'pipe' });
  console.log('OK: strict type check clean (tsconfig.check.json)');
} catch (error) {
  const e = error as { stdout?: Buffer; stderr?: Buffer };
  console.error(`${e.stdout?.toString() ?? ''}${e.stderr?.toString() ?? ''}`.trim());
  console.error('\nFAIL: type errors above');
  process.exit(1);
}
