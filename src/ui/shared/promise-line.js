/**
 * The Promise Line — Kept's signature object.
 *
 * Two days on a true day scale: the customer's promised day as a ringed railway stop, the live
 * Fix Version release day as a solid post, and the gap between them drawn in railway-delay
 * grammar. The geometry carries the verdict; the gap is red only when the promise slips:
 *
 *   SLIPPED      ◎━━━━━━ +35d ━━━━━━▮   red span, the delta figure above it
 *   ON_TRACK     ▮━━ 7d to spare ━━◎     grey span (plan before promise)
 *   same day     ◎ (filled ring)         "on the day" — or "same date · silent" (muted) after a rename
 *   UNSCHEDULED  ◎- - - - - - - - - ⌷    grey dashed open end: no release date, never "on track"
 *   UNKNOWN      ◎· · · · · · · · · ⌷    dotted: the plan is hidden from this viewer
 *   KEPT         ▮━━━◎ released          grey, released on or before the promise
 */
import { h } from './dom';
import { daysBetween, isIsoDate } from '../../core/state';
import { formatDay, formatSlip } from '../../core/labels';

const PAD = 4; // percent kept free at each end of a stand-alone line
// A stand-alone line shows a fixed window around the promise (two weeks before, six after), so
// one day is the same width in every state: +7d looks a fifth as long as +35d. It only widens when
// the plan falls outside that window.
const BEFORE = 14;
const AFTER = 42;

/** Percent position of `day` within `domain` ({ from, to } ISO days), clamped to [0, 100]. */
export function positionOf(day, domain) {
  const span = Math.max(1, daysBetween(domain.from, domain.to));
  const pct = (daysBetween(domain.from, day) / span) * 100;
  return Math.min(100, Math.max(0, pct));
}

function standaloneDomain(promised, plan) {
  let from = shift(promised, -BEFORE);
  let to = shift(promised, AFTER);
  if (plan && isIsoDate(plan)) {
    if (daysBetween(from, plan) < 7) from = shift(plan, -7);
    if (daysBetween(plan, to) < 7) to = shift(plan, 7);
  }
  return { from, to };
}

/** Maps a stand-alone domain onto PAD..100-PAD so pins never touch the frame. */
function standalonePos(day, domain) {
  return PAD + (positionOf(day, domain) * (100 - 2 * PAD)) / 100;
}

/**
 * Week marks with their dates under a stand-alone axis, counted from the promised day so the
 * promise always sits on a labelled mark. The scale is real days; the labels make that visible.
 */
function weekMarks(domain, pos, anchor) {
  const total = daysBetween(domain.from, domain.to);
  const step = total <= 70 ? 7 : total <= 140 ? 14 : 28;
  const marks = [];
  const first = daysBetween(domain.from, anchor) % step;
  for (let i = first; i <= total; i += step) {
    const day = shift(domain.from, i);
    const p = pos(day);
    marks.push(h('i', { class: 'pl-tick', style: { left: `${p}%` } }));
    const align = p > 94 ? 'end' : p < 6 ? 'start' : 'mid';
    marks.push(h('span', { class: `pl-week ${align}`, style: { left: `${p}%` }, 'aria-hidden': 'true' }, formatDay(day)));
  }
  return marks;
}

/**
 * Renders a Promise Line.
 * @param {object} v Verdict from the backend ({ state, slipDays, promisedDate, planDate, planVersionName, renamedFromBound, reason })
 * @param {object} [opts] { compact: boolean, domain: {from,to} (shared axis for ledger rows), label: string for aria }
 */
export function promiseLine(v, opts = {}) {
  const compact = Boolean(opts.compact);
  const promised = v.promisedDate;
  const plan = isIsoDate(v.planDate) ? v.planDate : null;
  const domain = opts.domain || standaloneDomain(promised, plan);
  const pos = (day) => (opts.domain ? positionOf(day, domain) : standalonePos(day, domain));

  const parts = [h('div', { class: 'pl-axis' })];
  if (!compact && !opts.domain) parts.push(...weekMarks(domain, pos, promised));
  const pPromised = pos(promised);
  let ariaText = '';

  const sameDay = plan && daysBetween(promised, plan) === 0;
  const quietRename = sameDay && v.renamedFromBound;

  if (v.state === 'UNSCHEDULED' || v.state === 'UNKNOWN') {
    // No dated plan: the line runs from the promise to an open end at the right of the frame.
    const end = opts.domain ? 100 : 100 - PAD;
    const start = Math.min(pPromised, end - 8);
    const cls = v.state;
    parts.push(h('div', { class: `pl-span ${cls}`, style: { left: `${start}%`, width: `${Math.max(0, end - start)}%` } }));
    parts.push(h('div', { class: 'pl-pin', style: { left: `${pPromised}%` } }));
    parts.push(h('div', { class: `pl-plan ${cls === 'UNKNOWN' ? 'unknown' : 'open'}`, style: { left: `${end}%` } }));
    const why = cls === 'UNKNOWN'
      ? 'plan hidden'
      : v.planVersionName ? `${v.planVersionName} has no date` : 'no fix version';
    if (!compact) {
      parts.push(h('div', { class: `pl-delta ${cls}`, style: { left: `${(start + end) / 2}%` } }, cls === 'UNKNOWN' ? "Can't see the plan" : 'No release date'));
      parts.push(label('start', pPromised, 'Promised ', formatDay(promised)));
      parts.push(label('end', end, '', why));
    }
    ariaText = `Promised ${formatDay(promised)}; ${why}.`;
  } else if (sameDay) {
    // The release lands on the promised stop: the ring fills (ink, or muted after a silent rename).
    parts.push(h('div', { class: `pl-pin same${quietRename ? ' silent' : ''}`, style: { left: `${pPromised}%` } }));
    if (!compact) {
      parts.push(h('div', { class: `pl-delta at-pin ${quietRename ? 'QUIET' : 'ON_TRACK'}`, style: { left: `${pPromised}%` } },
        quietRename ? 'Same date · silent' : v.state === 'KEPT' ? 'Released on the day' : 'On the day'));
      parts.push(label('mid', pPromised, 'Promised ', formatDay(promised), ` · ${v.planVersionName || 'plan'} ships ${formatDay(plan)}`));
    }
    ariaText = `Promised ${formatDay(promised)}; ${v.planVersionName || 'plan'} ships the same day.`;
  } else {
    const pPlan = pos(plan);
    const left = Math.min(pPromised, pPlan);
    const width = Math.abs(pPlan - pPromised);
    const late = v.state === 'SLIPPED' || daysBetween(promised, plan) > 0;
    const spanState = late ? 'SLIPPED' : v.state === 'KEPT' ? 'KEPT' : 'ON_TRACK';
    parts.push(h('div', { class: `pl-span ${spanState}`, style: { left: `${left}%`, width: `${width}%` } }));
    parts.push(h('div', { class: 'pl-pin', style: { left: `${pPromised}%` } }));
    parts.push(h('div', { class: 'pl-plan', style: { left: `${pPlan}%` } }));
    const gap = Math.abs(daysBetween(promised, plan));
    const deltaText = late ? formatSlip(gap) : v.state === 'KEPT' ? `Released ${gap}d early` : `${gap}d to spare`;
    if (!compact) {
      parts.push(h('div', { class: `pl-delta ${spanState}`, style: { left: `${left + width / 2}%` } }, deltaText));
      const planText = `${v.planVersionName ? `${v.planVersionName} · ` : ''}`;
      // Labels sit inside the span when it is wide enough, and point outward when it is short.
      const inward = width >= 30;
      const [first, second] = late ? [pPromised, pPlan] : [pPlan, pPromised];
      const firstText = late ? ['Promised ', formatDay(promised)] : [planText, formatDay(plan)];
      const secondText = late ? [planText, formatDay(plan)] : ['Promised ', formatDay(promised)];
      parts.push(label(inward ? 'start' : 'end', first, ...firstText));
      parts.push(label(inward ? 'end' : 'start', second, ...secondText));
    }
    ariaText = `Promised ${formatDay(promised)}; ${v.planVersionName || 'plan'} ${formatDay(plan)}; ${deltaText}.`;
  }

  return h('div', { class: `pl${compact ? ' compact' : ''}`, role: 'img', 'aria-label': opts.label ? `${opts.label}: ${ariaText}` : ariaText }, parts);
}

function label(side, pct, prefix, strong, ...rest) {
  return h('div', { class: `pl-label ${side}`, 'data-at': String(pct), style: { left: `${pct}%` } }, prefix, h('b', null, strong), ...rest);
}

const LABEL_GAP = 10;

/**
 * Places the date labels of every full-size Promise Line by measured pixels instead of percent:
 * inside the span when both fit, outside it otherwise, always inside the frame and never on top of
 * each other. The CSS placement stays as the no-JS fallback. Call after each render and on resize.
 */
export function fitLineLabels(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  for (const line of scope.querySelectorAll('.pl:not(.compact)')) {
    const width = line.clientWidth;
    if (!width) continue;
    const items = [...line.querySelectorAll('.pl-label')]
      .map((el) => ({ el, a: (Number(el.dataset.at) * width) / 100, w: el.offsetWidth, mid: el.classList.contains('mid') }))
      .filter((it) => Number.isFinite(it.a))
      .sort((x, y) => x.a - y.a);
    const clamp = (l, w) => Math.max(0, Math.min(l, width - w));
    if (items.length === 1) {
      const [it] = items;
      it.l = clamp(it.mid ? it.a - it.w / 2 : it.el.classList.contains('end') ? it.a - it.w : it.a, it.w);
    } else if (items.length === 2) {
      const [p, q] = items;
      const inward = p.a + p.w + LABEL_GAP <= q.a - q.w;
      p.l = clamp(inward ? p.a : p.a - p.w, p.w);
      q.l = clamp(inward ? q.a - q.w : q.a, q.w);
      if (p.l + p.w + LABEL_GAP > q.l) {
        p.l = clamp(q.l - LABEL_GAP - p.w, p.w);
        if (p.l + p.w + LABEL_GAP > q.l) q.l = clamp(p.l + p.w + LABEL_GAP, q.w);
      }
    } else continue;
    for (const it of items) {
      it.el.style.left = `${Math.round(it.l)}px`;
      it.el.style.transform = 'none';
      it.el.style.textAlign = 'left';
    }
  }
}

/** The shared axis for a set of verdicts (ledger), padded a few days each side. */
export function sharedDomain(days, today) {
  const valid = days.filter(isIsoDate);
  if (today && isIsoDate(today)) valid.push(today);
  if (!valid.length) return null;
  valid.sort();
  const from = valid[0];
  const to = valid[valid.length - 1];
  const span = Math.max(14, daysBetween(from, to));
  const pad = Math.ceil(span * 0.05);
  return { from: shift(from, -pad), to: shift(to, pad) };
}

function shift(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Weekly tick days inside a domain (at most ~9), counted from `anchor` (the earliest real day) so it sits on a mark. */
export function ticks(domain, anchor) {
  const total = daysBetween(domain.from, domain.to);
  const step = total <= 63 ? 7 : total <= 126 ? 14 : 28;
  const start = anchor && isIsoDate(anchor) ? ((daysBetween(domain.from, anchor) % step) + step) % step : Math.ceil(step / 2);
  const out = [];
  for (let i = start; i <= total; i += step) out.push(shift(domain.from, i));
  return out;
}

/** Short delta text for a ledger row. */
export function deltaText(v) {
  if (v.state === 'SLIPPED') return formatSlip(v.slipDays);
  if (v.state === 'UNSCHEDULED') return 'no date';
  if (v.state === 'UNKNOWN') return 'hidden';
  if (v.state === 'KEPT') return 'kept';
  if (!v.planDate) return '';
  const spare = daysBetween(v.planDate, v.promisedDate);
  return spare === 0 ? 'on the day' : `${spare}d spare`;
}
