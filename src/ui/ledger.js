/**
 * Kept promise ledger (jira:projectPage). Promises grouped under the Fix Version they now ride
 * on, each row a compact Promise Line on one shared day axis, with the What-if simulator docked
 * beside it. A what-if never writes to Jira: affected rows preview the simulated plan in place
 * and say so, and clearing the scenario returns them to the live plan.
 */
import { view } from '@forge/bridge';
import { h, mount, plural, copyText } from './shared/dom';
import { call, openSearch } from './shared/api';
import { promiseLine, sharedDomain, ticks, positionOf, deltaText } from './shared/promise-line';
import { formatDay, formatDayLong, formatSlip } from '../core/labels';
import { addDays, isIsoDate } from '../core/state';
import { buildSample, SAMPLE_PREFIX, SAMPLE_PROMISE_OFFSET_DAYS, SAMPLE_SLIP_DAYS } from '../core/sample';

const root = document.getElementById('root');
let model = null;
let impact = null; // ImpactReport for the active scenario, or null
let whatIf = { mode: 'shift', versionId: '', days: 0, devIssueId: '', toVersionId: '' };
let busy = null; // 'seed' | 'reset'
let flash = null;
let simTimer = null;
let simSeq = 0;

async function load({ quiet = false } = {}) {
  if (!quiet || !model) mount(root, h('p', { class: 'loading', role: 'status' }, 'Checking every promise against live Jira dates…'));
  try {
    model = await call('getLedger');
    primeWhatIf();
    render();
    if (hasScenario()) simulate();
  } catch (error) {
    mount(root, h('div', { class: 'ledger' }, h('div', { class: 'ledger-main' },
      h('p', { class: 'notice error', role: 'alert' }, error.message),
      h('p', { class: 'retry' }, h('button', { class: 'btn secondary', onclick: () => load() }, 'Try again')))));
  }
}

/* ---------- what-if state ---------- */

function datedVersions() {
  return (model.versions || []).filter((v) => !v.released && !v.archived && isIsoDate(v.releaseDate))
    .sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : a.releaseDate > b.releaseDate ? 1 : 0));
}

/** Default the simulator to the version (and dev issue) most promises ride on. */
function primeWhatIf() {
  const dated = datedVersions();
  const busiest = (model.groups || [])
    .filter((g) => g.version && dated.some((v) => v.id === g.version.id))
    .sort((a, b) => b.promises.length - a.promises.length)[0];
  if (!dated.some((v) => v.id === whatIf.versionId)) whatIf.versionId = busiest ? busiest.version.id : dated[0] ? dated[0].id : '';
  const devs = model.devIssues || [];
  if (!devs.some((d) => d.id === whatIf.devIssueId)) {
    const withPromises = devs.find((d) => (model.groups || []).some((g) => g.promises.some((p) => p.record.devIssueId === d.id)));
    whatIf.devIssueId = withPromises ? withPromises.id : devs[0] ? devs[0].id : '';
  }
  const dev = devs.find((d) => d.id === whatIf.devIssueId);
  const current = dev && (dev.fixVersions || [])[0];
  if (!dated.some((v) => v.id === whatIf.toVersionId) || (current && whatIf.toVersionId === current.id)) {
    const later = dated.filter((v) => !current || v.id !== current.id);
    whatIf.toVersionId = later.length ? later[later.length - 1].id : '';
  }
}

function hasScenario() {
  return whatIf.mode === 'shift' ? Boolean(whatIf.versionId) && whatIf.days !== 0 : Boolean(whatIf.devIssueId && whatIf.toVersionId);
}

function scenario() {
  return whatIf.mode === 'shift'
    ? { kind: 'shiftVersion', versionId: whatIf.versionId, days: whatIf.days }
    : { kind: 'moveIssue', devIssueId: whatIf.devIssueId, toVersionId: whatIf.toVersionId };
}

function scheduleSimulate() {
  clearTimeout(simTimer);
  simTimer = setTimeout(simulate, 120);
}

async function simulate() {
  if (!hasScenario()) { impact = null; render(); return; }
  const seq = ++simSeq;
  try {
    const report = await call('simulate', { scenario: scenario() });
    if (seq !== simSeq) return;
    impact = report;
  } catch (error) {
    if (seq !== simSeq) return;
    impact = { error: error.message };
  }
  render();
}

/* ---------- ledger rows ---------- */

function allDays() {
  const days = [];
  for (const g of model.groups || []) {
    for (const p of g.promises) { days.push(p.record.promisedDate); if (p.verdict.planDate) days.push(p.verdict.planDate); }
  }
  if (impact && impact.affected) for (const r of impact.affected) if (r.after.planDate) days.push(r.after.planDate);
  return days;
}

function afterFor(id) {
  if (!impact || !impact.affected) return null;
  const row = impact.affected.find((r) => r.promise.id === id);
  if (!row) return null;
  const changed = row.after.state !== row.before.state || row.after.planDate !== row.before.planDate;
  return changed ? row.after : null;
}

function rowFor(p, domain) {
  const after = afterFor(p.record.id);
  const v = after || p.verdict;
  return h('div', { class: `grid-row prow${after ? ' whatif' : ''}`, 'data-id': p.record.id },
    h('div', { class: 'who' },
      h('b', { title: p.record.customerLabel }, p.record.customerLabel),
      h('span', null, h('span', { class: 'key' }, p.record.customerIssueKey), ` promised ${formatDay(p.record.promisedDate)} · ${p.record.devIssueKey}`,
        after ? h('span', { class: 'preview' }, `Preview: ${after.planVersionName || 'plan'} ${after.planDate ? formatDay(after.planDate) : 'has no date'}`) : null)),
    promiseLine(v, { compact: true, domain, label: `${p.record.customerLabel}${after ? ' (what-if)' : ''}` }),
    h('div', { class: `delta ${v.state}` }, after ? h('span', null, deltaText(v), h('span', { class: 'sr-only' }, ' if this happens')) : deltaText(v)));
}

function groupOrder(a, b) {
  const da = a.version && a.version.releaseDate;
  const db = b.version && b.version.releaseDate;
  if (da && db) return da < db ? -1 : da > db ? 1 : a.version.name.localeCompare(b.version.name);
  if (da) return -1;
  if (db) return 1;
  if (a.version && !b.version) return -1;
  if (!a.version && b.version) return 1;
  return 0;
}

function groupBlock(g, domain) {
  const v = g.version;
  const slipped = g.promises.filter((p) => p.verdict.state === 'SLIPPED').length;
  return h('section', { class: 'vgroup', 'aria-label': v ? `Version ${v.name}` : 'No fix version' },
    h('div', { class: 'vhead' },
      h('h2', null, v ? v.name : 'No fix version'),
      v ? h('span', { class: `date${v.releaseDate ? '' : ' none'}` }, v.releaseDate ? `${v.released ? 'Released ' : ''}${formatDayLong(v.releaseDate)}` : 'no release date') : null,
      v && shiftedTo(v) ? h('span', { class: 'date preview-date' }, `→ ${formatDayLong(shiftedTo(v))} in this preview`) : null,
      h('span', { class: 'meta' }, plural(g.promises.length, 'promise'), slipped ? ` · ${slipped} slipped` : '')),
    g.promises.map((p) => rowFor(p, domain)));
}

/** The simulated release date of a version under the active shift scenario, if any. */
function shiftedTo(v) {
  if (!impact || impact.error || whatIf.mode !== 'shift' || !whatIf.days || v.id !== whatIf.versionId || !v.releaseDate) return null;
  return addDays(v.releaseDate, whatIf.days);
}

function statusSentence(counts, total) {
  if (!total) return h('p', { class: 'status-line QUIET' }, 'No promises are recorded against this project yet.');
  const parts = [];
  if (counts.SLIPPED) parts.push(h('span', { class: 'slip' }, `${plural(counts.SLIPPED, 'promise')} ${counts.SLIPPED === 1 ? 'has' : 'have'} slipped`));
  if (counts.UNSCHEDULED) parts.push(h('span', { class: 'amber' }, `${counts.UNSCHEDULED} ${counts.UNSCHEDULED === 1 ? 'has' : 'have'} no release date`));
  if (counts.UNKNOWN) parts.push(h('span', { class: 'unknown' }, `${counts.UNKNOWN} can't be checked by you`));
  if (counts.ON_TRACK) parts.push(`${counts.ON_TRACK} ${counts.ON_TRACK === 1 ? 'is' : 'are'} on track`);
  if (counts.KEPT) parts.push(`${counts.KEPT} kept`);
  const out = [];
  parts.forEach((p, i) => { if (i) out.push(i === parts.length - 1 ? ' and ' : ', '); out.push(p); });
  const previewing = impact && !impact.error && hasScenario();
  // The dot takes the worst live state, so the sentence's colour matches its first clause.
  const worst = counts.SLIPPED ? 'SLIPPED' : counts.UNSCHEDULED ? 'UNSCHEDULED' : counts.UNKNOWN ? 'UNKNOWN' : 'ON_TRACK';
  return h('p', { class: `status-line ${worst}` }, previewing ? h('span', { class: 'muted' }, 'Live in Jira: ') : null, out, '. ',
    h('span', { class: 'muted' }, 'Checked against live Fix Version dates just now.'));
}

/* ---------- dock ---------- */

function dock() {
  const dated = datedVersions();
  const devs = model.devIssues || [];
  const set = (k, num) => (e) => { whatIf[k] = num ? Number(e.target.value) : e.target.value; render(); scheduleSimulate(); };
  const selected = dated.find((v) => v.id === whatIf.versionId);
  const shifted = selected ? addDays(selected.releaseDate, whatIf.days) : null;

  const controls = whatIf.mode === 'shift'
    ? [h('div', { class: 'field' },
        h('label', { for: 'wi-version' }, 'Release'),
        dated.length ? h('select', { id: 'wi-version', onchange: set('versionId') },
          dated.map((v) => h('option', { value: v.id, selected: v.id === whatIf.versionId }, `${v.name} · ${formatDayLong(v.releaseDate)}`)))
          : h('p', { class: 'muted' }, 'No unreleased version in this project has a release date.')),
      selected ? h('div', { class: 'field' },
        h('label', { for: 'wi-days' }, 'Move its release date by ', h('span', { class: 'shift-readout' }, `${whatIf.days > 0 ? '+' : ''}${whatIf.days} days`)),
        h('input', { id: 'wi-days', type: 'range', min: '-14', max: '42', step: '1', value: String(whatIf.days), oninput: set('days', true), 'aria-valuetext': `${whatIf.days} days, ${formatDay(shifted)}` }),
        h('span', { class: 'hint' }, `${formatDay(selected.releaseDate)} → ${formatDayLong(shifted)}`)) : null]
    : [h('div', { class: 'field' },
        h('label', { for: 'wi-dev' }, 'Dev issue'),
        devs.length ? h('select', { id: 'wi-dev', onchange: set('devIssueId') },
          devs.map((d) => h('option', { value: d.id, selected: d.id === whatIf.devIssueId }, `${d.key} · ${(d.fixVersions || []).map((v) => v.name).join(', ') || 'no version'}`)))
          : h('p', { class: 'muted' }, 'No dev issue here has customer promises yet.')),
      h('div', { class: 'field' },
        h('label', { for: 'wi-to' }, 'Move it to'),
        h('select', { id: 'wi-to', onchange: set('toVersionId') },
          dated.map((v) => h('option', { value: v.id, selected: v.id === whatIf.toVersionId }, `${v.name} · ${formatDayLong(v.releaseDate)}`))))];

  return h('aside', { class: 'dock', 'aria-label': 'What-if simulator' },
    h('section', { class: 'tool whatif-tool', 'aria-label': 'What if the plan moves?' },
      h('h2', null, 'What if the plan moves?'),
      h('p', { class: 'lead' }, 'Preview which customer dates break before anyone edits Jira. Nothing is saved.'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Scenario' },
        h('button', { type: 'button', 'aria-pressed': String(whatIf.mode === 'shift'), onclick: () => { whatIf.mode = 'shift'; render(); scheduleSimulate(); } }, 'Shift a release'),
        h('button', { type: 'button', 'aria-pressed': String(whatIf.mode === 'move'), onclick: () => { whatIf.mode = 'move'; render(); scheduleSimulate(); } }, 'Move an issue')),
      controls,
      impactBlock()),
    sampleBlock());
}

function impactBlock() {
  if (!hasScenario()) return h('div', { class: 'impact' }, h('p', { class: 'muted' }, 'Pick a release and drag the date, or choose an issue and a target version.'));
  if (!impact) return h('div', { class: 'impact' }, h('p', { class: 'muted', role: 'status' }, 'Working it out…'));
  if (impact.error) return h('div', { class: 'impact' }, h('p', { class: 'notice error', role: 'alert' }, impact.error));
  const slipped = impact.newlySlipped.length + impact.worsened.length;
  const recovered = impact.recovered.length;
  const restricted = impact.restrictedCount || 0;
  let headline; let cls;
  if (slipped) { headline = `${plural(slipped, 'promise')} would slip, up to ${formatSlip(impact.maxSlipDays)}`; cls = 'SLIPPED'; }
  else if (recovered) { headline = `${plural(recovered, 'promise')} would be back on track`; cls = 'ON_TRACK'; }
  else if (impact.affected.length || restricted) { headline = 'No customer date breaks · stays silent'; cls = 'QUIET'; }
  else { headline = 'No recorded promise depends on this'; cls = 'QUIET'; }
  const rows = [...impact.newlySlipped, ...impact.worsened, ...impact.recovered];
  const safest = impact.safestAlternative;
  return h('div', { class: 'impact', 'aria-live': 'polite' },
    h('p', { class: 'muted' }, impact.scenarioLabel),
    h('p', { class: `headline ${cls}` }, headline),
    rows.length ? h('ul', null, rows.map((r) => h('li', null,
      h('div', null, h('b', null, r.promise.customerLabel), ' ', h('span', { class: 'key' }, r.promise.customerIssueKey)),
      h('div', { class: 'line2' }, `Promised ${formatDay(r.promise.promisedDate)} · `,
        r.after.state === 'SLIPPED' ? `${formatSlip(r.after.slipDays)} (${r.after.planVersionName} ${formatDay(r.after.planDate)})`
          : r.after.state === 'UNSCHEDULED' ? 'no release date' : `on track (${formatDay(r.after.planDate)})`)))) : null,
    restricted ? h('p', { class: 'line2 restricted-note' }, `+${plural(restricted, 'promise')} on customer issues you can't open.`) : null,
    safest && whatIf.mode === 'move' ? h('p', { class: 'safest' },
      safest.keepsAll ? 'Latest version that keeps every promise: ' : 'Least damaging version: ',
      h('b', null, `${safest.version.name} · ${formatDay(safest.version.releaseDate)}`),
      safest.keepsAll ? '' : ` (${formatSlip(safest.totalSlipDays)} in total)`) : null,
    h('p', { class: 'clear' }, h('button', { class: 'btn link', onclick: () => { whatIf.days = 0; whatIf.mode = 'shift'; impact = null; render(); } }, 'Clear what-if')));
}

function sampleBlock() {
  const s = model.sample || { present: false, canManage: false };
  // Dates count from the day you seed: promise, 4.2 and 4.2.1 on today + 14, 4.3 35 days later.
  const sample = isIsoDate(model.today) ? buildSample(model.today) : null;
  const versions = sample
    ? sample.versions.map((v) => `${v.name} (${formatDay(v.releaseDate)})`).join(', ')
    : `4.2, 4.2.1 (today + ${SAMPLE_PROMISE_OFFSET_DAYS} days) and 4.3 (${SAMPLE_SLIP_DAYS} days later)`;
  return h('section', { class: 'sample tool', 'aria-label': 'Sample workspace' },
    h('h2', null, s.present ? 'Sample workspace is ready' : 'Try it on sample data'),
    h('p', null, s.present
      ? 'Move the sample dev ticket between 4.2, 4.2.1 and 4.3 in Jira and watch the promises follow. Reset re-creates the sample with dates counted from today and removes only what Kept created.'
      : `Creates versions ${versions}, two customer tickets with promise comments and two dev tickets in this project, all prefixed ${SAMPLE_PREFIX}. Dates count from today.`),
    s.canManage ? h('div', { class: 'acts' },
      // Brand blue only when seeding is the page's next step; with live promises it is a side tool.
      s.present ? null : h('button', { class: (model.groups || []).some((g) => g.promises.length) ? 'btn secondary' : 'btn primary', disabled: Boolean(busy), onclick: () => runSample('seedSample') }, busy === 'seedSample' ? 'Creating…' : 'Seed sample workspace'),
      s.present ? h('button', { class: 'btn secondary', disabled: Boolean(busy), onclick: () => runSample('resetSample') }, busy === 'resetSample' ? 'Resetting…' : 'Reset sample') : null)
      : h('p', null, 'Only project admins can create sample data here.'));
}

async function runSample(name) {
  busy = name; render();
  try {
    const result = await call(name);
    flash = { kind: 'ok', text: name === 'seedSample' ? `Sample workspace created${result && result.created ? ` (${Object.values(result.created).flat().length} items)` : ''}.` : 'Sample reset to its original dates.' };
  } catch (error) {
    flash = { kind: 'error', text: error.message };
  }
  busy = null;
  impact = null;
  await load({ quiet: true });
}

/* ---------- page ---------- */

function render() {
  if (!model) return;
  const groups = [...(model.groups || [])].filter((g) => g.promises.length).sort(groupOrder);
  const total = groups.reduce((n, g) => n + g.promises.length, 0);
  const domain = sharedDomain(allDays());
  const days = allDays().filter(isIsoDate).sort();
  const tickDays = domain ? ticks(domain, days[0]) : [];
  const slippedJql = (model.jql && model.jql.slipped) || 'issue.property[kept].state = "SLIPPED"';
  const copyStatus = h('span', { class: 'muted', role: 'status' });

  const main = h('main', { class: 'ledger-main' },
    flash ? h('p', { class: `notice ${flash.kind}`, role: 'status' }, flash.text) : null,
    h('h1', null, `Customer promises in ${model.project.name || model.project.key}`),
    statusSentence(model.counts || {}, total),
    impact && !impact.error && hasScenario() ? h('p', { class: 'notice' }, `Previewing “${impact.scenarioLabel}”. Rows that change show the simulated plan; Jira is unchanged.`) : null,
    domain && total ? h('div', { class: 'ticks', 'aria-hidden': 'true' }, h('div', { class: 'grid-row' },
      h('div'),
      h('div', { class: 'scale' }, tickDays.map((d) => {
        const pct = positionOf(d, domain);
        // A label at the very right would have to hang inward onto its neighbour, so it is left out
        // (each row states its own dates); one near the left hangs inward so it never clips, even when
        // a narrow Jira frame puts a few per cent at only a few pixels.
        if (pct > 96) return null;
        return h('span', { class: pct < 8 ? 'start' : 'mid', style: { left: `${pct}%` } }, formatDay(d));
      })),
      h('div'))) : null,
    total ? groups.map((g) => groupBlock(g, domain)) : h('div', { class: 'empty' },
      h('p', null, 'Open a customer issue and use ', h('b', null, 'Record promise'), ', or seed the sample workspace to see how Kept follows a release.')),
    total ? h('div', { class: 'jql ledger-jql' },
      h('span', null, 'Find every slipped promise'),
      h('code', null, slippedJql),
      h('button', { class: 'btn link', onclick: async () => { copyStatus.textContent = (await copyText(slippedJql)) ? 'Copied' : 'Copy blocked — select the query'; } }, 'Copy JQL'),
      h('button', { class: 'btn link', onclick: () => openSearch(slippedJql) }, 'Open in search'),
      copyStatus) : null,
    model.restrictedCount ? h('p', { class: 'ledger-note' }, `+${plural(model.restrictedCount, 'promise')} on customer issues you can't open are counted but not shown.`) : null);

  // Keep focus on the control the user is dragging across re-renders.
  const active = document.activeElement && document.activeElement.id;
  const before = linePositions();
  mount(root, h('div', { class: 'ledger' }, main, dock()));
  slideFrom(before);
  if (active) { const el = document.getElementById(active); if (el) el.focus(); }
  flash = null;
}

/*
 * The one authored motion: when a what-if moves a plan date, the plan post and its span slide
 * from where they were to where they would be. Rows are rebuilt on every render, so the old
 * geometry is captured first and replayed into the new nodes before CSS transitions take over.
 */
function linePositions() {
  const out = new Map();
  for (const row of root.querySelectorAll('.prow[data-id]')) {
    const plan = row.querySelector('.pl-plan');
    const span = row.querySelector('.pl-span');
    out.set(row.dataset.id, { plan: plan && plan.style.left, spanLeft: span && span.style.left, spanWidth: span && span.style.width });
  }
  return out;
}

function slideFrom(before) {
  if (!before.size || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const moves = [];
  for (const row of root.querySelectorAll('.prow[data-id]')) {
    const old = before.get(row.dataset.id);
    const plan = row.querySelector('.pl-plan');
    const span = row.querySelector('.pl-span');
    if (!old || !plan || !old.plan || old.plan === plan.style.left) continue;
    moves.push([plan, 'left', old.plan, plan.style.left]);
    if (span && old.spanLeft && old.spanWidth) {
      moves.push([span, 'left', old.spanLeft, span.style.left], [span, 'width', old.spanWidth, span.style.width]);
    }
  }
  if (!moves.length) return;
  for (const [el, prop, from] of moves) { el.style.transition = 'none'; el.style[prop] = from; }
  void root.offsetWidth; // commit the old geometry before animating to the new one
  for (const [el, prop, , to] of moves) { el.style.transition = ''; el.style[prop] = to; }
}

window.addEventListener('message', (event) => {
  if (event.data === 'kept:refresh') load({ quiet: true });
});

// Jira's design tokens (light or dark) arrive before the first render; offline, the CSS fallbacks apply.
if (window.top === window.self) document.documentElement.classList.add('standalone');
try { view.theme.enable().catch(() => {}); } catch { /* no host theming: keep the fallbacks */ }
load();
