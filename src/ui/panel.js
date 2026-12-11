/**
 * Kept issue panel (jira:issuePanel). One panel, two roles:
 *   - on a customer ticket: each recorded promise as a verdict sentence + Promise Line, comment
 *     suggestions to confirm in one click, and the Record promise drawer;
 *   - on a dev ticket customer promises depend on: the preventive warning, before anyone moves it.
 * Every open re-reads Jira live on the backend (recompute-on-read), so nothing here is cached.
 */
import { view } from '@forge/bridge';
import { h, mount, plural, copyText } from './shared/dom';
import { call, openSearch } from './shared/api';
import { fitLineLabels, promiseLine, sharedDomain } from './shared/promise-line';
import { formatDay, formatDayLong, formatSlip } from '../core/labels';
import { computeVerdict, daysBetween, isIsoDate } from '../core/state';

const root = document.getElementById('root');
let model = null;
let drawer = null; // { promisedDate, devIssueKey, otherKey, quoteExcerpt, customerLabel, sourceId, error, busy }
let flash = null;
let removing = null; // { id, busy }: the promise whose Remove is waiting for Confirm remove

async function load({ quiet = false } = {}) {
  if (!quiet || !model) mount(root, h('p', { class: 'loading', role: 'status' }, 'Checking live Jira dates…'));
  try {
    model = await call('getPanel');
    render();
  } catch (error) {
    mount(root, h('div', { class: 'panel' },
      h('p', { class: 'notice error', role: 'alert' }, error.message),
      h('p', { class: 'retry' }, h('button', { class: 'btn secondary', onclick: () => load() }, 'Try again'))));
  }
}

/* ---------- sentences ---------- */

function verdictSentence(record, v) {
  const who = record.customerLabel;
  const ver = v.planVersionName;
  switch (v.state) {
    case 'SLIPPED':
      return [h('span', { class: 'n' }, `Slipped ${plural(v.slipDays, 'day')}`), ` past the promise to ${who}`];
    case 'ON_TRACK': {
      const spare = daysBetween(v.planDate, v.promisedDate);
      return spare === 0
        ? `On track — ${ver} ships ${formatDay(v.planDate)}, the day promised to ${who}`
        : `On track — ${ver} ships ${formatDay(v.planDate)}, ${plural(spare, 'day')} before the promise to ${who}`;
    }
    case 'KEPT':
      return `Kept — ${ver} released ${formatDay(v.planDate)}, in time for ${who}`;
    case 'UNSCHEDULED':
      return v.reason === 'NO_FIX_VERSION'
        ? `Unscheduled — ${record.devIssueKey} has no fix version yet`
        : `Unscheduled — ${ver || 'its version'} has no release date`;
    case 'UNKNOWN':
    default:
      return v.reason === 'DEV_ERROR'
        ? "Can't check right now — Jira didn't answer for the dev issue"
        : "Can't check — you can't open the dev issue this promise depends on";
  }
}

function transitionText(entry) {
  if (!entry) return null;
  const to = entry.to && entry.to.versionName;
  const from = entry.from && entry.from.versionName;
  const move = from && to && from !== to ? `${from} → ${to}` : to || '';
  switch (entry.kind) {
    case 'FIRST': return { text: `Recorded against ${to || 'the plan'}${entry.to && entry.to.planDate ? ` (${formatDay(entry.to.planDate)})` : ''}`, cls: '' };
    case 'SAME_DATE_MOVE': return { text: `${move} on the same date · silent`, cls: 'silent' };
    case 'EARLIER': return { text: `${move} moved earlier · silent`, cls: 'silent' };
    case 'SLIPPED': return { text: `${move ? `${move} ` : ''}slipped ${formatSlip(entry.slipDays)} · alert`, cls: 'alert' };
    case 'SLIP_WORSENED': return { text: `${move ? `${move} ` : ''}slip grew to ${formatSlip(entry.slipDays)} · alert`, cls: 'alert' };
    case 'SLIP_REDUCED': return { text: `${move ? `${move} ` : ''}slip cut to ${formatSlip(entry.slipDays)}`, cls: '' };
    case 'RECOVERED': return { text: `${move ? `${move} ` : ''}back on track · cleared`, cls: '' };
    case 'UNSCHEDULED': return { text: `${move ? `${move} ` : ''}lost its release date · alert`, cls: 'alert' };
    case 'UNKNOWN': return { text: 'Plan became unreadable', cls: 'silent' };
    case 'KEPT': return { text: `${to || 'Version'} released · kept`, cls: '' };
    default: return null;
  }
}

function subLine(item) {
  const last = [...(item.history || [])].reverse().find((e) => e.kind !== 'NO_CHANGE' && e.kind !== 'FIRST');
  const t = transitionText(last);
  const bits = [];
  if (item.dev) bits.push(h('span', { class: 'key' }, item.dev.key));
  if (t && last.from && last.to && last.from.versionName !== last.to.versionName) bits.push(` moved ${last.from.versionName} → ${last.to.versionName}`);
  bits.push(bits.length ? ' · checked live against Jira just now' : 'Checked live against Jira just now');
  return h('p', { class: 'sub' }, bits);
}

/* ---------- blocks ---------- */

function promiseBlock(item) {
  const { record, verdict } = item;
  const history = (item.history || []).filter((e) => e.kind !== 'NO_CHANGE').slice(-5).reverse();
  const alerts = (item.history || []).filter((e) => e.alert).length;
  return h('section', { class: 'promise', 'aria-label': `Promise to ${record.customerLabel}` },
    h('h2', { class: `verdict ${verdict.state}` }, verdictSentence(record, verdict)),
    subLine(item),
    promiseLine(verdict, { label: `Promise to ${record.customerLabel}` }),
    record.quoteExcerpt ? h('p', { class: 'quote' }, record.quoteExcerpt) : null,
    record.devIssueKey ? h('p', { class: 'binding' },
      'Bound to ', h('span', { class: 'key' }, record.devIssueKey),
      item.dev && item.dev.summary ? ` ${item.dev.summary}` : '',
      record.boundVersionName ? ` · on ${record.boundVersionName} when recorded` : '',
      ` · promised ${formatDayLong(record.promisedDate)}`)
      : h('p', { class: 'binding' }, `Bound to a dev issue you can't open · promised ${formatDayLong(record.promisedDate)}. Ask its project admin for browse access to see the plan.`),
    history.length ? h('ul', { class: 'history', 'aria-label': 'What changed' },
      history.map((e) => {
        const t = transitionText(e);
        if (!t) return null;
        return h('li', null, h('span', null, formatDay(String(e.at).slice(0, 10))), h('span', { class: t.cls }, t.text));
      })) : null,
    h('div', { class: 'row-actions' },
      h('span', { class: 'muted' }, alerts === 0 ? 'No alerts recorded' : `${plural(alerts, 'alert')} recorded`, ' — only real slips alert; same-date moves stay silent'),
      removeControls(record)));
}

/** Remove is two steps: "Remove promise" asks, "Confirm remove" deletes. Both lock while busy. */
function removeControls(record) {
  if (!removing || removing.id !== record.id) {
    return h('button', { class: 'btn link', type: 'button', onclick: () => { removing = { id: record.id, busy: false }; render(); focusRemove('confirm'); } }, 'Remove promise');
  }
  const busy = removing.busy;
  return h('span', { class: 'confirm-remove', role: 'group', 'aria-label': `Remove the ${formatDay(record.promisedDate)} promise?` },
    h('span', { class: 'muted' }, `Remove the ${formatDay(record.promisedDate)} promise? `),
    h('button', { class: 'btn link danger', type: 'button', 'data-remove': 'confirm', disabled: busy, onclick: () => remove(record) }, busy ? 'Removing…' : 'Confirm remove'),
    h('button', { class: 'btn link', type: 'button', 'data-remove': 'cancel', disabled: busy, onclick: () => { removing = null; render(); } }, 'Cancel'));
}

function focusRemove(which) {
  const el = root.querySelector(`[data-remove="${which}"]`);
  if (el) el.focus();
}

function dependentsBlock(dep) {
  const total = dep.visible.length + dep.restrictedCount;
  const plan = dep.planVersion;
  const planText = plan
    ? plan.releaseDate ? `Planned for ${plan.name} on ${formatDayLong(plan.releaseDate)}.` : `Planned for ${plan.name}, which has no release date.`
    : 'No fix version set.';
  const depDomain = sharedDomain(dep.visible.flatMap((d) => [d.promisedDate, d.verdict.planDate]));
  return h('section', { class: 'promise', 'aria-label': 'Customer promises that depend on this issue' },
    h('h2', { class: `warn-head ${worstState(dep.visible.map((d) => d.verdict.state))}` }, `${plural(total, 'customer promise')} ${total === 1 ? 'depends' : 'depend'} on ${dep.devIssue.key}`),
    h('p', { class: 'sub' }, `${planText} Check the effect before you move it.`),
    dep.visible.length ? h('ul', { class: 'dep-list' }, dep.visible.map((d) => h('li', null,
      h('div', { class: 'who' }, h('b', { title: d.customerLabel }, d.customerLabel), h('span', null, h('span', { class: 'key' }, d.customerIssueKey), ` promised ${formatDay(d.promisedDate)}`)),
      promiseLine(d.verdict, { compact: true, domain: depDomain, label: d.customerLabel }),
      h('span', { class: `chip ${d.verdict.state}` }, chipText(d.verdict))))) : null,
    dep.restrictedCount ? h('p', { class: 'restricted' },
      `+${plural(dep.restrictedCount, 'promise')} on customer issues you can't open. Kept counts ${dep.restrictedCount === 1 ? 'it' : 'them'} but won't show ${dep.restrictedCount === 1 ? 'its' : 'their'} details.`) : null,
    dep.moveOptions && dep.moveOptions.length ? [
      h('h3', { class: 'section-title' }, 'If you move it'),
      h('table', { class: 'moves' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Move to'), h('th', { scope: 'col' }, 'Effect on these promises'))),
        h('tbody', null, dep.moveOptions.map((o) => {
          const date = o.version.releaseDate ? formatDay(o.version.releaseDate) : 'no date';
          let effect; let cls;
          if (!o.version.releaseDate) { effect = `${plural(total, 'promise')} would become unscheduled`; cls = 'SLIPPED'; }
          else if (lateCount(o) > 0) { effect = `${lateText(o)}, up to ${formatSlip(o.maxSlipDays)}`; cls = 'SLIPPED'; }
          else { effect = 'Every promise still on time · no alert'; cls = 'QUIET'; }
          return h('tr', null, h('td', null, h('b', null, o.version.name), ` · ${date}`), h('td', { class: `effect ${cls}` }, effect));
        })))] : null);
}

/** The state that colours a group's dot: anything slipped wins, then no date, then hidden, else holding. */
function worstState(states) {
  for (const s of ['SLIPPED', 'UNSCHEDULED', 'UNKNOWN']) if (states.includes(s)) return s;
  return states.length ? 'ON_TRACK' : 'QUIET';
}

/** Promises late on a candidate version: newly slipped, slipping further, or still slipped. */
function lateCount(o) {
  if (typeof o.late === 'number') return o.late;
  return (o.newlySlipped || 0) + (o.worsened || 0) + (o.stillSlipped || 0);
}

function lateText(o) {
  const parts = [];
  if (o.newlySlipped) parts.push(`${o.newlySlipped} would slip`);
  if (o.worsened) parts.push(`${o.worsened} would slip further`);
  if (o.stillSlipped) parts.push(`${o.stillSlipped} would stay late`);
  return parts.join(', ') || `${lateCount(o)} would be late`;
}

function chipText(v) {
  if (v.state === 'SLIPPED') return `Slipped ${formatSlip(v.slipDays)}`;
  if (v.state === 'ON_TRACK') return 'On track';
  if (v.state === 'KEPT') return 'Kept';
  if (v.state === 'UNSCHEDULED') return 'Unscheduled';
  return 'Unknown';
}

function suggestionsBlock(list) {
  if (!list.length) return null;
  return h('section', { class: 'tool', 'aria-label': 'Dates found in comments' },
    h('h3', { class: 'section-title' }, list.length === 1 ? 'A date in this issue looks like a promise' : `${list.length} dates in this issue look like promises`),
    list.slice(0, 3).map((s) => {
      const dev = devFor(s);
      return h('div', { class: 'suggestion' },
        h('div', null,
          h('p', { class: 'what' }, h('b', null, formatDayLong(s.promisedDate)), s.version ? ` · ${s.version.name}` : '', dev ? [' · ', h('span', { class: 'key' }, dev.key)] : ''),
          h('p', { class: 'src' }, `“${s.quoteExcerpt}”`)),
        h('div', { class: 'acts' },
          dev ? h('button', { class: 'btn primary', onclick: (e) => confirmSuggestion(s, dev, e.currentTarget) }, `Confirm ${formatDay(s.promisedDate)}`) : null,
          h('button', { class: 'btn secondary', onclick: () => openDrawer(s) }, dev ? 'Edit' : 'Review')));
    }));
}

/** The linked dev issue a suggestion most likely depends on: one already on the matched version, else the only link. */
function devFor(s) {
  const linked = model.linkedIssues || [];
  if (s.version) {
    const onVersion = linked.find((i) => (i.fixVersions || []).some((v) => v.id === s.version.id));
    if (onVersion) return onVersion;
  }
  return linked.length === 1 ? linked[0] : null;
}

/* ---------- record drawer ---------- */

/**
 * A short customer name guessed from summaries shaped like "ACME — SSO login loop" or
 * "Globex: export truncates". The user can edit it; when there is no such prefix the backend
 * falls back to the trimmed summary.
 */
function customerGuess() {
  const summary = String((model.issue && model.issue.summary) || '').replace(/^\[[^\]]*\]\s*/, '');
  const m = /^(.{2,80}?)\s+(?:—|–|-|:)\s+\S/.exec(summary) || /^(.{2,80}?):\s+\S/.exec(summary);
  return m ? m[1].trim() : '';
}

function openDrawer(s) {
  const dev = s ? devFor(s) : (model.linkedIssues || [])[0];
  drawer = {
    promisedDate: s ? s.promisedDate : '',
    devIssueKey: dev ? dev.key : '',
    otherKey: '',
    quoteExcerpt: s ? s.quoteExcerpt : '',
    customerLabel: customerGuess(),
    sourceId: s ? s.sourceId : undefined,
    error: null,
    busy: false,
  };
  render();
  const first = root.querySelector('.drawer input, .drawer select');
  if (first) first.focus();
}

function previewVerdict() {
  if (!drawer || !isIsoDate(drawer.promisedDate)) return null;
  const dev = (model.linkedIssues || []).find((i) => i.key === drawer.devIssueKey);
  if (!dev) return null;
  const record = { promisedDate: drawer.promisedDate, boundVersionId: null };
  return computeVerdict(record, { status: 'ok', key: dev.key, id: dev.id, fixVersions: dev.fixVersions || [] });
}

function drawerBlock() {
  const linked = model.linkedIssues || [];
  const usingOther = drawer.devIssueKey === '__other' || !linked.length;
  const pv = previewVerdict();
  const set = (k) => (e) => { drawer[k] = e.target.value; render(); };
  return h('form', { class: 'drawer tool', 'aria-label': 'Record promise', onsubmit: submitDrawer },
    h('h2', null, 'Record a promised date'),
    h('div', { class: 'field-row' },
      h('div', { class: 'field' },
        h('label', { for: 'kept-date' }, 'Promised to the customer for'),
        h('input', { id: 'kept-date', type: 'date', required: true, value: drawer.promisedDate, onchange: set('promisedDate') })),
      h('div', { class: 'field' },
        h('label', { for: 'kept-dev' }, 'Depends on dev issue'),
        linked.length ? h('select', { id: 'kept-dev', onchange: set('devIssueKey') },
          linked.map((i) => h('option', { value: i.key, selected: drawer.devIssueKey === i.key },
            `${i.key} · ${(i.fixVersions || []).map((v) => v.name).join(', ') || 'no fix version'}`)),
          h('option', { value: '__other', selected: drawer.devIssueKey === '__other' }, 'Another issue key…')) : null,
        usingOther ? h('input', { id: linked.length ? 'kept-other' : 'kept-dev', type: 'text', placeholder: 'e.g. APP-41', autocapitalize: 'characters', value: drawer.otherKey, oninput: (e) => { drawer.otherKey = e.target.value; }, 'aria-label': 'Dev issue key' }) : null)),
    h('div', { class: 'field' },
      h('label', { for: 'kept-customer' }, 'Customer'),
      h('input', { id: 'kept-customer', type: 'text', maxlength: '120', autocomplete: 'off', value: drawer.customerLabel, placeholder: 'Customer or account name', 'aria-describedby': 'kept-customer-hint', oninput: (e) => { drawer.customerLabel = e.target.value; } }),
      h('span', { class: 'hint', id: 'kept-customer-hint' }, 'Leave blank to use the issue summary.')),
    h('div', { class: 'field' },
      h('label', { for: 'kept-quote' }, 'What was promised'),
      h('textarea', { id: 'kept-quote', maxlength: '280', oninput: (e) => { drawer.quoteExcerpt = e.target.value; } }, drawer.quoteExcerpt),
      h('span', { class: 'hint' }, 'Quote the commitment as the customer heard it. Up to 280 characters.')),
    pv ? h('div', { class: 'preview' },
      h('p', { class: 'sub' }, 'Against the live plan right now:'),
      promiseLine(pv, { label: 'Preview' })) : null,
    drawer.error ? h('p', { class: 'notice error', role: 'alert' }, drawer.error) : null,
    h('div', { class: 'drawer-actions' },
      h('button', { class: 'btn primary', type: 'submit', disabled: drawer.busy }, drawer.busy ? 'Recording…' : 'Record promise'),
      h('button', { class: 'btn secondary', type: 'button', onclick: () => { drawer = null; render(); } }, 'Cancel')));
}

async function submitDrawer(event) {
  event.preventDefault();
  const key = drawer.devIssueKey === '__other' || !(model.linkedIssues || []).length ? drawer.otherKey.trim().toUpperCase() : drawer.devIssueKey;
  if (!isIsoDate(drawer.promisedDate)) { drawer.error = 'Pick the date you promised the customer.'; render(); return; }
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) { drawer.error = 'Enter the dev issue key this date depends on, like APP-41.'; render(); return; }
  drawer.busy = true; drawer.error = null; render();
  try {
    await call('recordPromise', { promisedDate: drawer.promisedDate, devIssueKey: key, quoteExcerpt: drawer.quoteExcerpt.trim(), customerLabel: drawer.customerLabel.trim() || undefined, sourceId: drawer.sourceId });
    const date = drawer.promisedDate;
    drawer = null;
    flash = { kind: 'ok', text: `Recorded. Kept now holds ${formatDayLong(date)} against ${key}.` };
    await load({ quiet: true });
  } catch (error) {
    drawer.busy = false; drawer.error = error.message; render();
  }
}

async function confirmSuggestion(s, dev, button) {
  button.disabled = true;
  button.textContent = 'Recording…';
  try {
    await call('recordPromise', { promisedDate: s.promisedDate, devIssueKey: dev.key, quoteExcerpt: s.quoteExcerpt, customerLabel: customerGuess() || undefined, sourceId: s.sourceId });
    flash = { kind: 'ok', text: `Recorded ${formatDayLong(s.promisedDate)} against ${dev.key}.` };
    await load({ quiet: true });
  } catch (error) {
    flash = { kind: 'error', text: error.message };
    render();
  }
}

async function remove(record) {
  if (!removing || removing.id !== record.id || removing.busy) return;
  removing.busy = true;
  render();
  try {
    await call('removePromise', { id: record.id });
    removing = null;
    flash = { kind: 'ok', text: `Removed the ${formatDay(record.promisedDate)} promise. The Jira search property was updated.` };
    await load({ quiet: true });
  } catch (error) {
    removing = null;
    flash = { kind: 'error', text: error.message };
    render();
  }
}

/* ---------- page ---------- */

function jqlFooter() {
  const jql = (model.jql && model.jql.slipped) || 'issue.property[kept].state = "SLIPPED"';
  const status = h('span', { class: 'muted', role: 'status' });
  return h('div', { class: 'foot' },
    h('div', { class: 'jql' },
      h('span', null, 'Find every slipped promise'),
      h('code', null, jql),
      h('button', { class: 'btn link', onclick: async () => { status.textContent = (await copyText(jql)) ? 'Copied' : 'Copy blocked — select the query'; } }, 'Copy JQL'),
      h('button', { class: 'btn link', onclick: () => openSearch(jql) }, 'Open in search'),
      status),
    model.reconciled ? h('p', { class: 'sub' }, "Jira's search property was out of date; Kept rewrote it from the live plan just now.") : null);
}

function render() {
  if (!model) return;
  const promises = model.promises || [];
  const dep = model.dependents && (model.dependents.visible.length + model.dependents.restrictedCount) > 0 ? model.dependents : null;
  const recorded = new Set(promises.map((p) => `${p.record.promisedDate}|${p.record.devIssueKey}`));
  const suggestions = (model.suggestions || []).filter((s) => {
    const dev = devFor(s);
    return !(dev && recorded.has(`${s.promisedDate}|${dev.key}`));
  });

  // Verdict first, then the drawing and rows; actions close the panel. An empty issue leads with
  // its own sentence, and Record promise is the one primary action only when nothing else is offered.
  const empty = !promises.length && !dep;
  const lead = empty ? h('div', { class: 'empty' },
    h('p', { class: 'verdict' }, 'No customer date is bound to this issue yet'),
    h('p', { class: 'sub' }, 'Record a date you promised a customer and Kept holds it against the Fix Version it depends on.')) : null;
  const count = [promises.length ? plural(promises.length, 'customer promise') + ' on this issue' : null,
    dep ? 'Customer dates depend on this issue' : null].filter(Boolean).join(' · ');
  const actions = drawer ? null : h('div', { class: 'panel-actions' },
    h('button', { class: `btn${empty && !suggestions.length ? ' primary' : ''}`, onclick: () => openDrawer(null) }, 'Record promise'),
    count ? h('p', { class: 'sub' }, count) : null);

  mount(root, h('main', { class: 'panel' },
    flash ? h('p', { class: `notice ${flash.kind}`, role: 'status' }, flash.text) : null,
    h('h1', { class: 'sr-only' }, `Kept · ${model.issue.key}`),
    lead,
    dep ? dependentsBlock(dep) : null,
    promises.map(promiseBlock),
    drawer ? drawerBlock() : suggestionsBlock(suggestions),
    actions,
    promises.length || dep ? jqlFooter() : null));
  flash = null;
  fitLineLabels(root);
}

window.addEventListener('resize', () => fitLineLabels(root));

window.addEventListener('message', (event) => {
  if (event.data === 'kept:refresh') load({ quiet: true });
});

// Jira's design tokens (light or dark) arrive before the first render; offline, the CSS fallbacks apply.
if (window.top === window.self) document.documentElement.classList.add('standalone');
try { view.theme.enable().catch(() => {}); } catch { /* no host theming: keep the fallbacks */ }
load();
