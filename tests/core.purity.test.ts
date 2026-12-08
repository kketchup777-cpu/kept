import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CORE = join(import.meta.dirname, '..', 'src', 'core');
const FILES = readdirSync(CORE).filter((f) => f.endsWith('.ts'));

test('src/core has the expected modules', () => {
  for (const f of ['types.ts', 'state.ts', 'adf.ts', 'parser.ts', 'impact.ts', 'visibility.ts', 'sample.ts', 'labels.ts', 'index.ts']) {
    assert.ok(FILES.includes(f), `missing ${f}`);
  }
});

for (const file of FILES) {
  test(`src/core/${file} is pure`, () => {
    const src = readFileSync(join(CORE, file), 'utf8');
    const specifiers = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const dynamic = [...src.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of [...specifiers, ...dynamic]) {
      assert.ok(spec.startsWith('./'), `${file} imports "${spec}" from outside src/core`);
      assert.ok(!/\.(ts|js)$/.test(spec), `${file} import "${spec}" must be extensionless`);
    }
    assert.ok(!src.includes('Date.now'), `${file} reads the clock (Date.now)`);
    assert.ok(!/new\s+Date\s*\(\s*\)/.test(src), `${file} reads the clock (new Date())`);
    assert.ok(!src.includes('Math.random'), `${file} uses Math.random`);
    assert.ok(!src.includes('@forge'), `${file} references @forge`);
    assert.ok(!/['"`]node:/.test(src), `${file} references a node: module`);
    assert.ok(!/\b(?:enum|namespace)\s+\w+\s*\{/.test(src), `${file} uses non-erasable TypeScript`);
  });
}
