/**
 * Gate: zero external egress ("Runs on Atlassian").
 *
 *   manifest.yml        no remotes, no permissions.external, no CSP relaxation (permissions.content)
 *   src/, prompts/,     no absolute URL outside the allow-list, no fetch / http(s) / WebSocket /
 *   fixtures/, scripts  external client in app code. The ONLY fetch allowed is the offline review
 *                       shim and review console in review/ (outside src/, so `forge lint`/`forge deploy`
 *                       never package them), which build-ui.mjs bundles into demo/ only, never build/.
 *   UI HTML/CSS         no <link href=…>, @import or url(http…) — everything ships in the bundle.
 *   build/ (if built)   the deployed bundles: no demo shim, no remote CSS/HTML references, and the only
 *                       URL hosts are @forge/bridge's console doc-link strings (never requested).
 *                       @forge/bridge's own internal fetch (platform i18n/object-store) is not app egress.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { parse } from 'yaml';

const repoRoot = join(import.meta.dirname, '..');
const TEXT = new Set(['.ts', '.js', '.mjs', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.svg', '.txt']);
const DEMO_ONLY = (rel: string) => rel.startsWith('review/');
/** Hosts that may appear as text: XML namespaces, docs links, and @forge/bridge's console doc links. */
const SOURCE_HOSTS = new Set(['www.w3.org', 'developer.atlassian.com', 'go.atlassian.com']);
const BUILD_HOSTS = new Set(['www.w3.org', 'developer.atlassian.com', 'go.atlassian.com', 'iframe-resizer.com']);
const SELF = 'scripts/check-no-egress.ts';

function walk(path: string): string[] {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return [];
  }
  if (stat.isFile()) return [path];
  if (path.endsWith('node_modules')) return [];
  return readdirSync(path).flatMap((entry) => walk(join(path, entry)));
}

const findings: string[] = [];
let scanned = 0;

// Manifest configuration.
const manifestText = readFileSync(join(repoRoot, 'manifest.yml'), 'utf8');
const manifest = (parse(manifestText) ?? {}) as Record<string, any>;
if (manifest.remotes !== undefined) findings.push('manifest.yml: remotes declared');
if (manifest.permissions?.external !== undefined) findings.push('manifest.yml: permissions.external declared');
if (manifest.permissions?.content !== undefined) findings.push('manifest.yml: permissions.content (CSP relaxation) declared');

const codePatterns: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bfetch\s*\(/, reason: 'fetch in app code' },
  { pattern: /from\s+['"](node:)?https?['"]|require\(\s*['"](node:)?https?['"]\s*\)/, reason: 'node http/https client' },
  { pattern: /from\s+['"](axios|node-fetch|undici|got)['"]/, reason: 'external HTTP client' },
  { pattern: /new\s+WebSocket\s*\(|new\s+EventSource\s*\(|navigator\.sendBeacon/, reason: 'outbound socket/beacon' },
  { pattern: /\bXMLHttpRequest\b/, reason: 'XMLHttpRequest' },
];

function urlHosts(source: string): string[] {
  const hosts: string[] = [];
  for (const url of source.match(/https?:\/\/[^\s'"`)<>\]]+/g) ?? []) {
    if (url.includes('${')) continue;
    try {
      hosts.push(new URL(url.replace(/[.,;:]+$/, '')).host);
    } catch {
      /* not a URL */
    }
  }
  return hosts;
}

function remoteAssets(rel: string, source: string): void {
  const ext = extname(rel);
  if (ext === '.html') {
    if (/<link\b[^>]*\bhref\s*=\s*["']?(https?:)?\/\//i.test(source)) findings.push(`${rel}: <link> to a remote asset`);
    if (/<script\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\//i.test(source)) findings.push(`${rel}: remote <script>`);
    if (/<(img|iframe|source)\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\//i.test(source)) findings.push(`${rel}: remote media`);
  }
  if (ext === '.css' || ext === '.html') {
    if (/@import\b/i.test(source)) findings.push(`${rel}: CSS @import`);
    if (/url\(\s*["']?(https?:)?\/\//i.test(source)) findings.push(`${rel}: CSS url() to a remote host`);
  }
}

// Sources.
for (const root of ['src', 'review', 'prompts', 'fixtures', 'scripts', 'manifest.yml']) {
  for (const file of walk(join(repoRoot, root))) {
    const rel = relative(repoRoot, file).split('\\').join('/');
    if (!TEXT.has(extname(file)) || rel === SELF) continue;
    const source = readFileSync(file, 'utf8');
    scanned += 1;
    const appCode = rel.startsWith('src/') && !DEMO_ONLY(rel);
    if (appCode) for (const { pattern, reason } of codePatterns) if (pattern.test(source)) findings.push(`${rel}: ${reason}`);
    for (const host of urlHosts(source)) if (!SOURCE_HOSTS.has(host) && !(rel.startsWith('scripts/') && host === '127.0.0.1')) findings.push(`${rel}: external host ${host}`);
    remoteAssets(rel, source);
  }
}

// Deployed bundles, when built.
let bundles = 0;
for (const file of walk(join(repoRoot, 'build'))) {
  const rel = relative(repoRoot, file).split('\\').join('/');
  if (!TEXT.has(extname(file)) || rel.startsWith('build/.')) continue;
  const source = readFileSync(file, 'utf8');
  scanned += 1;
  bundles += 1;
  if (source.includes('/__resolver/') || source.includes('/__demo/')) findings.push(`${rel}: contains the offline demo shim`);
  for (const host of urlHosts(source)) if (!BUILD_HOSTS.has(host)) findings.push(`${rel}: external host ${host}`);
  remoteAssets(rel, source);
}

if (findings.length > 0) {
  for (const f of findings) console.error(`EGRESS ${f}`);
  console.error(`\nFAIL: ${findings.length} egress finding(s) across ${scanned} file(s)`);
  process.exit(1);
}
console.log(`OK: ${scanned} file(s) scanned (${bundles} deployed bundle file(s)), zero external egress, no remotes/external permissions`);
