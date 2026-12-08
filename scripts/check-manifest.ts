/**
 * Gate: manifest.yml keeps every K1 live-verified invariant and the hard rules
 * (exact event names, entityProperty fragment, hourly sweep, exactly four scopes, no egress
 * configuration, every handler an exported function, every agent action a GET action).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { manifestFindings } from './lib/manifest-invariants';

const repoRoot = join(import.meta.dirname, '..');
const findings = await manifestFindings(readFileSync(join(repoRoot, 'manifest.yml'), 'utf8'), repoRoot);
if (findings.length > 0) {
  for (const f of findings) console.error(`MANIFEST ${f}`);
  console.error(`\nFAIL: ${findings.length} manifest invariant(s) broken`);
  process.exit(1);
}
console.log('OK: manifest keeps all K1 invariants (events, index fragment, sweep, 4 scopes, handlers, GET actions)');
