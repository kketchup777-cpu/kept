/**
 * Manifest K1 invariants, plus negative cases proving each check actually fires.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { manifestFindings, WRONG_VERSION_EVENT } from '../scripts/lib/manifest-invariants';

const repoRoot = join(import.meta.dirname, '..');
const manifest = readFileSync(join(repoRoot, 'manifest.yml'), 'utf8');

test('shipped manifest keeps every K1 invariant and every handler resolves to an exported function', async () => {
  assert.deepEqual(await manifestFindings(manifest, repoRoot), []);
});

test('shipped manifest: exact event names, index fragment, hourly sweep, four scopes, no egress config', () => {
  assert.ok(manifest.includes('avi:jira:updated:issue'));
  assert.ok(manifest.includes('avi:jira:updated:version'));
  assert.ok(!manifest.includes(WRONG_VERSION_EVENT));
  assert.ok(!/^\s*remotes:/m.test(manifest));
  assert.ok(!/external:/.test(manifest));
  assert.ok(/handler: forge\/resolvers\.handler/.test(manifest), 'handlers are relative to src/');
});

const mutate = async (from: string | RegExp, to: string) => {
  const changed = manifest.replace(from, to);
  assert.notEqual(changed, manifest, `mutation ${String(from)} did not apply`);
  return manifestFindings(changed);
};

test('each invariant fires on a broken manifest', async () => {
  assert.ok((await mutate('- avi:jira:updated:version', `- ${WRONG_VERSION_EVENT}`)).some((f) => f.includes('never fires')));
  assert.ok((await mutate('- avi:jira:updated:issue', '- avi:jira:created:issue')).some((f) => f.includes('avi:jira:updated:issue')));
  assert.ok((await mutate(/ignoreSelf: false/, 'ignoreSelf: true')).some((f) => f.includes('ignoreSelf')));
  assert.ok((await mutate('type: number', 'type: string')).some((f) => f.includes('entityProperty')));
  assert.ok((await mutate('interval: hour', 'interval: day')).some((f) => f.includes('scheduledTrigger')));
  assert.ok((await mutate('    - storage:app', '    - storage:app\n    - manage:jira-configuration')).some((f) => f.includes('scopes')));
  assert.ok((await mutate('    - storage:app', '')).some((f) => f.includes('scopes')));
  assert.ok((await mutate('actionVerb: GET', 'actionVerb: CREATE')).some((f) => f.includes('GET')));
  assert.ok((await mutate('        - draft-customer-update', '        - draft-customer-update\n        - send-email')).some((f) => f.includes('send-email')));
  assert.ok((await mutate('permissions:', 'remotes:\n  - key: x\n    baseUrl: https://example.invalid\npermissions:')).some((f) => f.includes('remotes')));
  assert.ok((await mutate('permissions:\n  scopes:', 'permissions:\n  external:\n    fetch:\n      backend: [example.invalid]\n  scopes:')).some((f) => f.includes('external')));
  assert.ok((await mutate('function: sweep', 'function: sweeper')).some((f) => f.includes('unknown function sweeper')));
  assert.ok((await mutate('key: act-at-risk', 'key: action-list-at-risk-promises')).some((f) => f.includes('23 characters')));
  assert.ok((await mutate('nodejs24.x', 'nodejs22.x')).some((f) => f.includes('nodejs24.x')));
});

test('a handler path with src/ prefix or a missing export is caught', async () => {
  const badPrefix = manifest.replace('handler: forge/events.sweep', 'handler: src/forge/events.sweep');
  assert.ok((await manifestFindings(badPrefix, repoRoot)).some((f) => f.includes('relative to src')));
  const badExport = manifest.replace('handler: forge/events.sweep', 'handler: forge/events.sweepAll');
  assert.ok((await manifestFindings(badExport, repoRoot)).some((f) => f.includes('not an exported function')));
});
