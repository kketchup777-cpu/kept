/**
 * Offline review console (demo build only). It stands in for Jira itself: the buttons make the
 * same edits a person would make in Jira (move a dev ticket's Fix Version, change a release
 * date), the review server applies them to its in-memory Jira and fires Jira-shaped events into
 * the real Kept handlers, and the two frames re-read exactly as the deployed panel would.
 */
const $ = (sel) => document.querySelector(sel);
const log = $('#log');
const frames = { panel: $('#panel-frame'), ledger: $('#ledger-frame') };
let state = null;

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function note(text) {
  const li = el('li', {}, `${new Date().toLocaleTimeString()} — ${text}`);
  log.prepend(li);
}

async function op(name, body = {}) {
  const res = await fetch(`/__demo/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  note(json.ok === false ? `${name} failed: ${(json.error && json.error.message) || res.status}` : json.message || `${name} ${JSON.stringify(body)}`);
  await refreshState();
  for (const f of Object.values(frames)) f.contentWindow && f.contentWindow.postMessage('kept:refresh', '*');
}

function framesFromControls() {
  const viewer = $('#viewer').value;
  const issue = $('#issue').value;
  const project = $('#project').value;
  const width = $('#width').value;
  frames.panel.style.width = `${width}px`;
  frames.panel.src = `panel.html?issue=${encodeURIComponent(issue)}&viewer=${encodeURIComponent(viewer)}`;
  frames.ledger.src = `ledger.html?project=${encodeURIComponent(project)}&viewer=${encodeURIComponent(viewer)}`;
}

function fill(select, values, current) {
  select.replaceChildren(...values.map((v) => el('option', { value: v.value, ...(v.value === current ? { selected: '' } : {}) }, v.label)));
}

async function refreshState() {
  state = await (await fetch('/__demo/state')).json();
  const edits = $('#edits');
  edits.replaceChildren();
  for (const dev of state.devIssues || []) {
    const row = el('div', { class: 'edit-row' });
    row.append(el('span', { class: 'what' }, `${dev.key} on ${(dev.fixVersions || []).join(', ') || 'no version'}`));
    for (const v of state.versions || []) {
      if ((dev.fixVersions || []).includes(v.name)) continue;
      row.append(el('button', { type: 'button', onclick: () => op('moveIssue', { devIssueKey: dev.key, toVersionName: v.name }) }, `Move to ${v.name}`));
    }
    edits.append(row);
  }
  for (const v of state.versions || []) {
    const row = el('div', { class: 'edit-row' });
    row.append(el('span', { class: 'what' }, `${v.name} · ${v.releaseDate || 'no date'}${v.released ? ' · released' : ''}`));
    if (v.releaseDate) {
      row.append(el('button', { type: 'button', onclick: () => op('shiftVersion', { versionName: v.name, days: 7 }) }, '+7 days'));
      row.append(el('button', { type: 'button', onclick: () => op('shiftVersion', { versionName: v.name, days: -7 }) }, '−7 days'));
    }
    edits.append(row);
  }
}

async function init() {
  await refreshState();
  fill($('#viewer'), (state.viewers || ['support-lead']).map((v) => ({ value: v.id || v, label: v.label || v.id || v })), 'support-lead');
  fill($('#issue'), [...(state.customerIssues || []), ...(state.devIssues || [])].map((i) => ({ value: i.key, label: `${i.key} ${i.summary || ''}`.trim() })), (state.customerIssues || [])[0] && state.customerIssues[0].key);
  fill($('#project'), (state.projects || []).map((p) => ({ value: p.key, label: `${p.key} ${p.name || ''}`.trim() })), (state.devIssues || [])[0] && state.devIssues[0].key.split('-')[0]);
  for (const id of ['viewer', 'issue', 'project', 'width']) $(`#${id}`).addEventListener('change', framesFromControls);
  $('#drop').addEventListener('click', () => op('dropNextEvent'));
  $('#reset').addEventListener('click', () => op('reset'));
  framesFromControls();
}

window.addEventListener('message', (event) => {
  if (event.data && event.data.kept === 'navigate') note(`Kept asked Jira to open ${event.data.url}`);
});

init().catch((error) => note(`Review server not reachable: ${error.message}`));
