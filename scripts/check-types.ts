/**
 * Gate: `tsc --noEmit -p tsconfig.check.json` (strict, erasable syntax only).
 * Node's type stripping erases annotations without checking them; this is the type check.
 * SKIP only when no TypeScript compiler is installed.
 *
 * Also guards tsconfig.json, which `forge deploy` bundles with (ts-loader): with `noEmit: true`
 * there it fails with "TypeScript emitted no output" even though `forge lint` is clean
 * (seen on Kept's first development deploy, 2026-12-09). The no-emit check lives in
 * tsconfig.check.json only.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dirname, '..');
const deployConfig = JSON.parse(readFileSync(join(repoRoot, 'tsconfig.json'), 'utf8')) as { compilerOptions?: Record<string, unknown> };
if (deployConfig.compilerOptions?.noEmit === true || deployConfig.compilerOptions?.emitDeclarationOnly === true) {
  console.error('FAIL: tsconfig.json disables emit; forge deploy (ts-loader) would bundle nothing. Keep noEmit in tsconfig.check.json.');
  process.exit(1);
}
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
