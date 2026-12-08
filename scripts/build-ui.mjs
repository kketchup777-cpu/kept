/**
 * Bundles Kept's two Custom UI resources with @forge/bridge inlined (Forge Custom UI cannot
 * resolve bare module specifiers at runtime):
 *
 *   build/panel   jira:issuePanel   (src/ui/panel.js)
 *   build/ledger  jira:projectPage  (src/ui/ledger.js)
 *
 * With --demo it also writes demo/ for offline review: the same entry points with
 * `@forge/bridge` aliased to review/demo-bridge.js, plus the review console. demo/ is never a
 * manifest resource, and the deployed bundles are checked to contain no shim and no external URL.
 */
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const ui = join(repoRoot, 'src', 'ui');
// Review-only sources live outside src/ so Forge never packages or lints them as app code.
const review = join(repoRoot, 'review');
const demo = process.argv.includes('--demo');

const ENTRIES = [
  { name: 'panel', entry: 'panel.js', title: 'Kept', heading: 'Kept — customer promises on this issue', loading: 'Checking live Jira dates…',
    description: 'Customer-promised dates on this Jira issue, checked live against the Fix Version release date they depend on.' },
  { name: 'ledger', entry: 'ledger.js', title: 'Kept ledger', heading: 'Kept — customer promises in this project', loading: 'Checking every promise against live Jira dates…',
    description: 'Every customer promise in this Jira project, grouped by Fix Version, with a what-if release-date simulator.' },
];

const demoAlias = {
  name: 'kept-demo-bridge',
  setup(b) {
    b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: join(review, 'demo-bridge.js') }));
  },
};

function html({ title, heading, loading, description }, script) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <link rel="stylesheet" href="kept.css" />
  </head>
  <body>
    <div id="root"><h1 class="sr-only">${heading}</h1><p class="loading" role="status">${loading}</p></div>
    <script type="module" src="${script}"></script>
  </body>
</html>
`;
}

async function bundle(entry, outfile, { shim }) {
  await build({
    entryPoints: [join(ui, entry)],
    outfile,
    bundle: true,
    format: 'esm',
    target: ['es2020'],
    platform: 'browser',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning',
    plugins: shim ? [demoAlias] : [],
  });
}

/** The deployed bundle must not contain the review shim or reach any other origin. */
function assertDeployable(file) {
  const code = readFileSync(file, 'utf8');
  if (code.includes('/__resolver/')) throw new Error(`${file} contains the demo shim`);
  const urls = code.match(/https?:\/\/[^\s'"`)]+/g) || [];
  // Allowed: documentation links that @forge/bridge and its bundled iframe-resizer print inside
  // console warnings (never requested), the SVG namespace, and template fragments.
  const external = urls.filter((u) => !u.includes('${') &&
    !/^https?:\/\/(www\.w3\.org|developer\.atlassian\.com|go\.atlassian\.com|iframe-resizer\.com)\//.test(u));
  if (external.length) throw new Error(`${file} references external URLs: ${[...new Set(external)].slice(0, 5).join(', ')}`);
}

async function main() {
  for (const e of ENTRIES) {
    const { name, entry } = e;
    const out = join(repoRoot, 'build', name);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    await bundle(entry, join(out, 'app.js'), { shim: false });
    assertDeployable(join(out, 'app.js'));
    cpSync(join(ui, 'kept.css'), join(out, 'kept.css'));
    cpSync(join(ui, 'icon.svg'), join(out, 'icon.svg'));
    writeFileSync(join(out, 'index.html'), html(e, 'app.js'));
    console.log(`build/${name}/app.js  ${(readFileSync(join(out, 'app.js')).length / 1024).toFixed(1)} KB (bridge bundled)`);
  }

  if (!demo) return;
  const out = join(repoRoot, 'demo');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const e of ENTRIES) {
    const { name, entry } = e;
    await bundle(entry, join(out, `${name}.js`), { shim: true });
    const code = readFileSync(join(out, `${name}.js`), 'utf8');
    if (!code.includes('/__resolver/')) throw new Error(`demo/${name}.js did not resolve @forge/bridge to the demo shim`);
    writeFileSync(join(out, `${name}.html`), html({ ...e, title: `${e.title} (offline review)` }, `${name}.js`));
  }
  cpSync(join(ui, 'kept.css'), join(out, 'kept.css'));
  cpSync(join(ui, 'icon.svg'), join(out, 'icon.svg'));
  cpSync(join(review, 'index.html'), join(out, 'index.html'));
  cpSync(join(review, 'console.js'), join(out, 'console.js'));
  console.log('demo/  panel.html, ledger.html, index.html (bridge → demo shim)');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
