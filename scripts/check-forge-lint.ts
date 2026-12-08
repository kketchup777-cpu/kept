/**
 * Gate: the real `forge lint` reports 0 errors and 0 warnings.
 *
 * Our own manifest checks encode what we believe Forge requires; `forge lint` is what Forge
 * actually requires (SpecFence: the offline gate said 0 errors while `forge lint` found 9, and this
 * repo's first lint caught three function keys over 23 characters).
 *
 * App id: `forge lint` looks the app id up online and rejects both a malformed placeholder
 * ("must match a v4 UUID") and an unregistered one ("Your app could not be found"). Kept is
 * registered (b5b0b93d-…, 2026-12-09), so the repo is normally linted in place. If manifest.yml
 * ever carries the placeholder
 * `ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000` (e.g. in a fork), this gate lints
 * a STAGED COPY (temp dir) whose only change is the app id, taken from:
 *   1. $KEPT_LINT_APP_ID (an `ari:cloud:ecosystem::app/<uuid>` or bare uuid), else
 *   2. ../spike-k1/manifest.yml — Kept's own throwaway K1 spike app.
 * Lint is read-only: nothing is registered, deployed or installed. Once manifest.yml has a real
 * id, the repo is linted in place.
 *
 * SKIP only when the Forge CLI is not installed. Approvals (e.g. "major version upgrade because
 * scopes changed" relative to the borrowed app's last deployment) are platform notices, not defects.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = join(import.meta.dirname, '..');
const PLACEHOLDER = 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000';

function findForge(): string | null {
  for (const c of [process.env.FORGE_BIN, '/opt/homebrew/bin/forge', '/usr/local/bin/forge']) if (c && existsSync(c)) return c;
  try {
    return execFileSync('which', ['forge'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

/** The Forge CLI supports Node 22/24 only; prefer a supported node on PATH when installed. */
function supportedNodeDir(): string | null {
  for (const dir of ['/opt/homebrew/opt/node@24/bin', '/usr/local/opt/node@24/bin', '/opt/homebrew/opt/node@22/bin', '/usr/local/opt/node@22/bin']) {
    if (existsSync(join(dir, 'node'))) return dir;
  }
  return null;
}

function lintAppId(): string | null {
  const fromEnv = process.env.KEPT_LINT_APP_ID?.trim();
  if (fromEnv) return fromEnv.startsWith('ari:') ? fromEnv : `ari:cloud:ecosystem::app/${fromEnv}`;
  const spike = join(repoRoot, '..', 'spike-k1', 'manifest.yml');
  if (existsSync(spike)) {
    const m = /^\s*id:\s*(ari:cloud:ecosystem::app\/[0-9a-f-]{36})\s*$/m.exec(readFileSync(spike, 'utf8'));
    if (m) return m[1];
  }
  return null;
}

const forge = findForge();
if (!forge) {
  console.log('SKIP: forge CLI not installed — the platform schema was not checked (npm install -g @forge/cli).');
  process.exit(0);
}

const manifest = readFileSync(join(repoRoot, 'manifest.yml'), 'utf8');
let cwd = repoRoot;
let staged: string | null = null;
let note = 'linted the repository in place';
if (manifest.includes(PLACEHOLDER)) {
  const appId = lintAppId();
  if (!appId) {
    console.error('FAIL: manifest.yml has the placeholder app id and no lint app id is available.');
    console.error('      Set KEPT_LINT_APP_ID to a registered app id, or register Kept and put its id in manifest.yml.');
    process.exit(1);
  }
  for (const dir of ['build/panel', 'build/ledger']) {
    if (!existsSync(join(repoRoot, dir, 'index.html'))) {
      console.error(`FAIL: ${dir}/index.html is missing — run \`node scripts/build-ui.mjs\` first.`);
      process.exit(1);
    }
  }
  staged = mkdtempSync(join(tmpdir(), 'kept-lint-'));
  for (const entry of ['package.json', 'tsconfig.json', 'src', 'prompts', 'build']) cpSync(join(repoRoot, entry), join(staged, entry), { recursive: true });
  symlinkSync(join(repoRoot, 'node_modules'), join(staged, 'node_modules'));
  writeFileSync(join(staged, 'manifest.yml'), manifest.replace(PLACEHOLDER, appId));
  cwd = staged;
  note = `linted a staged copy with app.id ${appId} (manifest.yml keeps the placeholder)`;
}

const env = { ...process.env };
const nodeDir = supportedNodeDir();
if (nodeDir) env.PATH = `${nodeDir}:${env.PATH ?? ''}`;

let output = '';
let status = 0;
try {
  output = execFileSync(forge, ['lint', '--non-interactive'], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
} catch (error) {
  const e = error as { stdout?: string; stderr?: string; status?: number };
  output = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  status = e.status ?? 1;
} finally {
  if (staged) rmSync(staged, { recursive: true, force: true });
}

const summary = /(\d+) issues? \(([^)]+)\)/.exec(output);
const clean = /No issues found/i.test(output);
if (!summary && !clean) {
  console.error(output.trim().split('\n').slice(-20).join('\n'));
  console.error(`\nFAIL: forge lint did not produce a report (exit ${status})`);
  process.exit(1);
}
const counts = summary?.[2] ?? '';
const errors = Number(/(\d+) errors?/.exec(counts)?.[1] ?? 0);
const warnings = Number(/(\d+) warnings?/.exec(counts)?.[1] ?? 0);
const approvals = Number(/(\d+) approvals?/.exec(counts)?.[1] ?? 0);
if (errors > 0 || warnings > 0) {
  console.error(output.trim().split('\n').slice(-30).join('\n'));
  console.error(`\nFAIL: forge lint reported ${errors} error(s) and ${warnings} warning(s)`);
  process.exit(1);
}
console.log(`OK: forge lint reports 0 errors, 0 warnings${approvals ? ` (${approvals} platform approval notice)` : ''}`);
console.log(`     ${note}${nodeDir ? `; node from ${nodeDir}` : ''}`);
