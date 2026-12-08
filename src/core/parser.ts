/**
 * Live-Catalog promise suggester.
 *
 * Reads comment/description text and proposes the customer dates it contains, checked against
 * the real version catalog of the dev project. It only suggests: a human confirms every
 * promise before it is recorded, so the parser favours recall with honest confidence labels.
 *
 * Confidence: a sentence with a commitment cue ("we'll", "by", "ship", "ETA" …) is 'high';
 * a date without one (e.g. "we met on Dec 3 at the conference") is still returned, as
 * 'medium', so the user can dismiss it. We chose to keep such mentions rather than drop them,
 * because silently missing a real promise costs more than one extra dismissible chip.
 *
 * Every regex here is linear (no nested quantifiers), text is capped, and the whole entry
 * point is wrapped so that no input can make it throw.
 */

import type { ISODate, VersionInfo } from './types';
import { dayNumber, dayOfWeek, daysInMonth, effectiveDate, fromDayNumber, isIsoDate } from './state';

export interface TextSource {
  id: string;
  kind: 'comment' | 'description';
  createdDate: ISODate;
  text: string;
}

export interface Suggestion {
  promisedDate: ISODate;
  version: VersionInfo | null;
  quoteExcerpt: string;
  sourceId: string;
  confidence: 'high' | 'medium';
  basis: 'explicit-date' | 'version-mention' | 'relative-date';
}

const MAX_TEXT = 200_000;
const MAX_EXCERPT = 160;
/** Year inference window: an undated "Dec 15" means the next Dec 15 on/after (createdDate − 7d). */
const LOOKBACK_DAYS = 7;

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const ISO_RE = /(?<![\d.-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g;
const MONTH_DAY_RE = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![:.]\\d)(?:,?\\s+(\\d{4})\\b)?`, 'gi');
const DAY_MONTH_RE = new RegExp(`(?<![\\w.])(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b\\.?(?:,?\\s+(\\d{4})\\b)?`, 'gi');
const US_RE = /(?<![\w./-])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\w/])/g;

const CUE_RE = /\b(?:promise[sd]?|commit(?:s|ted|ment)?|will|we['’]ll|by|ships?|shipped|shipping|deliver(?:s|ed|y)?|eta|expect(?:s|ed)?|available|lands?|landing|fixed)\b/i;

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const SENTENCE_ABBREVIATIONS = new Set([...MONTH_KEYS, 'sept', 'approx', 'vs', 'e.g', 'i.e', 'mr', 'mrs', 'ms', 'dr']);

interface Span {
  start: number;
  end: number;
}
interface DateHit extends Span {
  date: ISODate;
}
interface VersionHit extends Span {
  version: VersionInfo;
}

// ---------------------------------------------------------------------------------------------
// Text helpers

/** Split text into sentences at newlines and at . ! ? followed by whitespace ("4.2.1" and "Dec. 15" stay intact). */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const push = (end: number) => {
    const s = text.slice(start, end).replace(/\s+/g, ' ').trim();
    if (s) out.push(s);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') {
      push(i);
      start = i + 1;
    } else if (ch === '.' || ch === '!' || ch === '?') {
      const next = text[i + 1];
      if (next !== undefined && !/\s/.test(next)) continue;
      if (ch === '.' && isAbbreviationBefore(text, i)) continue;
      push(i + 1);
      start = i + 1;
    }
  }
  push(text.length);
  return out;
}

function isAbbreviationBefore(text: string, dot: number): boolean {
  let j = dot;
  while (j > 0 && dot - j < 6 && /[A-Za-z.]/.test(text[j - 1])) j--;
  return SENTENCE_ABBREVIATIONS.has(text.slice(j, dot).toLowerCase());
}

/**
 * The sentence, cut to ≤ 160 chars on word boundaries around the matched span, with "…" marking cuts.
 * The matched phrase is always kept whole.
 */
export function excerpt(sentence: string, span: Span): string {
  if (sentence.length <= MAX_EXCERPT) return sentence;
  const budget = MAX_EXCERPT - 2; // room for two ellipses
  const spanLen = Math.min(span.end - span.start, budget);
  let start = Math.max(0, Math.min(span.start - Math.floor((budget - spanLen) / 2), sentence.length - budget));
  let end = Math.min(sentence.length, start + budget);
  if (start > 0 && sentence[start - 1] !== ' ') {
    const sp = sentence.indexOf(' ', start);
    if (sp !== -1 && sp < span.start) start = sp + 1;
  }
  if (end < sentence.length && sentence[end] !== ' ') {
    const sp = sentence.lastIndexOf(' ', end);
    if (sp >= span.end) end = sp;
  }
  const body = sentence.slice(start, end).trim();
  return `${start > 0 ? '…' : ''}${body}${end < sentence.length ? '…' : ''}`;
}

function overlaps(a: Span, taken: Span[]): boolean {
  return taken.some((t) => a.start < t.end && t.start < a.end);
}

// ---------------------------------------------------------------------------------------------
// Explicit dates

function monthFromWord(word: string): number {
  return MONTH_KEYS.indexOf(word.slice(0, 3).toLowerCase()) + 1;
}

/** "may"/"mar" in lower case are usually the verbs ("version 2 may slip"), not months. */
function isVerbMonth(word: string): boolean {
  return word === 'may' || word === 'mar';
}

/** Build a date from parts; a missing year is the next occurrence on/after the anchor day. */
function resolveDate(month: number, day: number, year: number | null, anchor: number | null): ISODate | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = (y: number) => `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (year !== null) {
    return day <= daysInMonth(year, month) ? iso(year) : null;
  }
  if (anchor === null) return null;
  const startYear = Number(fromDayNumber(anchor).slice(0, 4));
  for (let y = startYear; y < startYear + 8; y++) {
    if (day > daysInMonth(y, month)) continue;
    const candidate = iso(y);
    if (dayNumber(candidate) >= anchor) return candidate;
  }
  return null;
}

function parseYear(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return raw.length === 2 ? 2000 + n : n;
}

function findExplicitDates(s: string, anchor: number | null): DateHit[] {
  const hits: DateHit[] = [];
  const add = (start: number, end: number, date: ISODate | null) => {
    const span = { start, end };
    if (date && !overlaps(span, hits)) hits.push({ ...span, date });
  };
  for (const m of s.matchAll(ISO_RE)) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    add(m.index, m.index + m[0].length, isIsoDate(iso) ? iso : null);
  }
  for (const m of s.matchAll(MONTH_DAY_RE)) {
    if (isVerbMonth(m[1])) continue;
    add(m.index, m.index + m[0].length, resolveDate(monthFromWord(m[1]), Number(m[2]), parseYear(m[3]), anchor));
  }
  for (const m of s.matchAll(DAY_MONTH_RE)) {
    if (isVerbMonth(m[2])) continue;
    add(m.index, m.index + m[0].length, resolveDate(monthFromWord(m[2]), Number(m[1]), parseYear(m[3]), anchor));
  }
  for (const m of s.matchAll(US_RE)) {
    add(m.index, m.index + m[0].length, resolveDate(Number(m[1]), Number(m[2]), parseYear(m[3]), anchor));
  }
  return hits.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------------------------
// Version mentions

const WORD = /[\p{L}\p{N}_]/u;

/** Versions whose catalog name appears as a whole token ("4.2" does not match inside "4.2.1" or "14.2"). */
function findVersionMentions(s: string, catalog: VersionInfo[]): VersionHit[] {
  const lower = s.toLowerCase();
  const hits: VersionHit[] = [];
  const ordered = catalog
    .filter((v) => v && typeof v.name === 'string' && v.name.trim() !== '' && v.name.length <= 100 && !v.archived)
    .map((v, i) => ({ v, i }))
    .sort((a, b) => b.v.name.length - a.v.name.length || Number(!effectiveDate(a.v)) - Number(!effectiveDate(b.v)) || a.i - b.i);
  for (const { v } of ordered) {
    const name = v.name.trim().toLowerCase();
    const numericOnly = /^\d+$/.test(name);
    for (let idx = lower.indexOf(name); idx !== -1; idx = lower.indexOf(name, idx + 1)) {
      const end = idx + name.length;
      const before = lower[idx - 1] ?? '';
      const after = lower[end] ?? '';
      const afterNext = lower[end + 1] ?? '';
      let start = idx;
      let prefixed = false;
      if (before === 'v' && !/[\p{L}\p{N}_.]/u.test(lower[idx - 2] ?? '')) {
        start = idx - 1;
        prefixed = true;
      } else if (before && /[\p{L}\p{N}_.]/u.test(before)) continue;
      if (after && (WORD.test(after) || ((after === '.' || after === '-') && WORD.test(afterNext)))) continue;
      if (numericOnly && !prefixed && !/\b(?:version|release|ver|rel|in)\s+$/.test(lower.slice(Math.max(0, idx - 12), idx))) continue;
      const span = { start, end };
      if (!overlaps(span, hits)) hits.push({ ...span, version: v });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------------------------
// Relative dates

const IN_N_RE = /\bin\s+(\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(days?|weeks?)\b/gi;
const END_NEXT_WEEK_RE = /\bend\s+of\s+next\s+week\b/gi;
const END_THIS_WEEK_RE = /\bend\s+of\s+(?:the|this)\s+week\b/gi;
const NEXT_WEEK_RE = /\bnext\s+week\b/gi;
const END_MONTH_RE = /\bend\s+of\s+(the|this|next)\s+month\b/gi;
const WEEKDAY_RE = /\b(?:by|next|this|on|until|before)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\b/gi;
const TOMORROW_RE = /\btomorrow\b/gi;

/**
 * Relative phrases resolved against the source's createdDate (day number `c`):
 * "in N days/weeks" (+N / +7N), "next week" (+7), "end of next week" (Friday of next week),
 * "end of the week" (this Friday), "end of the month" (last day of that month),
 * "by/next Friday" (the next Friday strictly after c), "tomorrow" (+1).
 */
function findRelativeDates(s: string, c: number, taken: Span[]): DateHit[] {
  const hits: DateHit[] = [];
  const blocked = () => [...taken, ...hits];
  const scan = (re: RegExp, resolve: (m: RegExpMatchArray) => number | null) => {
    for (const m of s.matchAll(re)) {
      const span = { start: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
      const day = resolve(m);
      if (day !== null && !overlaps(span, blocked())) hits.push({ ...span, date: fromDayNumber(day) });
    }
  };
  const dow = dayOfWeek(fromDayNumber(c));
  const monday = c - ((dow + 6) % 7);
  scan(END_NEXT_WEEK_RE, () => monday + 7 + 4);
  scan(END_THIS_WEEK_RE, () => (monday + 4 >= c ? monday + 4 : monday + 11));
  scan(NEXT_WEEK_RE, () => c + 7);
  scan(END_MONTH_RE, (m) => {
    const created = fromDayNumber(c);
    let y = Number(created.slice(0, 4));
    let mo = Number(created.slice(5, 7));
    if (m[1].toLowerCase() === 'next') {
      mo += 1;
      if (mo > 12) {
        mo = 1;
        y += 1;
      }
    }
    return dayNumber(`${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(daysInMonth(y, mo)).padStart(2, '0')}`);
  });
  scan(IN_N_RE, (m) => {
    const raw = m[1].toLowerCase();
    const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    if (!n) return null;
    return c + (m[2].toLowerCase().startsWith('week') ? 7 * n : n);
  });
  scan(WEEKDAY_RE, (m) => {
    const target = WEEKDAYS[m[1].toLowerCase()];
    if (target === undefined) return null;
    return c + (((target - dow + 7) % 7) || 7);
  });
  scan(TOMORROW_RE, () => c + 1);
  return hits;
}

// ---------------------------------------------------------------------------------------------
// Entry point

const BASIS_RANK: Record<Suggestion['basis'], number> = { 'explicit-date': 3, 'version-mention': 2, 'relative-date': 1 };

function better(a: Suggestion, b: Suggestion): boolean {
  if (a.confidence !== b.confidence) return a.confidence === 'high';
  return BASIS_RANK[a.basis] > BASIS_RANK[b.basis];
}

function suggestFromSource(source: TextSource, catalog: VersionInfo[]): Suggestion[] {
  const text = String(source.text ?? '').slice(0, MAX_TEXT);
  const sourceId = String(source.id ?? '');
  const created = typeof source.createdDate === 'string' ? source.createdDate.slice(0, 10) : '';
  const c = isIsoDate(created) ? dayNumber(created) : null;
  const anchor = c === null ? null : c - LOOKBACK_DAYS;
  const out: Suggestion[] = [];

  for (const sentence of splitSentences(text)) {
    const confidence: Suggestion['confidence'] = CUE_RE.test(sentence) ? 'high' : 'medium';
    const dates = findExplicitDates(sentence, anchor);
    const versions = findVersionMentions(sentence, catalog);
    const make = (promisedDate: ISODate, version: VersionInfo | null, span: Span, basis: Suggestion['basis']): Suggestion => ({
      promisedDate,
      version,
      quoteExcerpt: excerpt(sentence, span),
      sourceId,
      confidence,
      basis,
    });

    if (dates.length > 0) {
      // A date and a version in one sentence are one promise: the explicit date wins, the version binds it.
      const v = versions.find((h) => effectiveDate(h.version)) ?? versions[0] ?? null;
      for (const d of dates) {
        const joint = v ? { start: Math.min(d.start, v.start), end: Math.max(d.end, v.end) } : d;
        const span = joint.end - joint.start <= MAX_EXCERPT - 2 ? joint : d;
        out.push(make(d.date, v ? v.version : null, span, 'explicit-date'));
      }
    } else {
      for (const h of versions) {
        const date = effectiveDate(h.version);
        if (date) out.push(make(date, h.version, h, 'version-mention'));
      }
    }
    if (c !== null) {
      for (const r of findRelativeDates(sentence, c, dates)) out.push(make(r.date, null, r, 'relative-date'));
    }
  }
  return out;
}

/**
 * Suggest customer promises found in comment/description text, checked against the live version catalog.
 *
 * Matches explicit dates (ISO, "Dec 15", "December 15th", "15 December", "the 15th of December",
 * "12/15", "12/15/2026"), catalog version mentions as whole tokens ("4.2", "v4.2", "release 4.2";
 * undated versions are skipped because a version without a date is not a date), and relative
 * phrases resolved from the source's createdDate. A date and a version in the same sentence give
 * ONE suggestion carrying both. Results are deduped by (promisedDate, sourceId), keeping the
 * strongest evidence, and sorted high confidence first, then newest source, then earliest date.
 * Never throws: bad input yields [].
 */
export function suggestPromises(sources: TextSource[], catalog: VersionInfo[]): Suggestion[] {
  try {
    if (!Array.isArray(sources)) return [];
    const cat = Array.isArray(catalog) ? catalog.filter((v) => v && typeof v === 'object') : [];
    const created = new Map<string, string>();
    const byKey = new Map<string, { s: Suggestion; order: number }>();
    let order = 0;
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      let found: Suggestion[];
      try {
        found = suggestFromSource(source, cat);
      } catch {
        continue;
      }
      created.set(String(source.id ?? ''), String(source.createdDate ?? ''));
      for (const s of found) {
        const key = `${s.promisedDate}|${s.sourceId}`;
        const prev = byKey.get(key);
        if (!prev) {
          byKey.set(key, { s, order: order++ });
        } else {
          const winner = better(s, prev.s) ? s : prev.s;
          const loser = winner === s ? prev.s : s;
          byKey.set(key, { s: { ...winner, version: winner.version ?? loser.version }, order: prev.order });
        }
      }
    }
    return [...byKey.values()]
      .sort((a, b) => {
        if (a.s.confidence !== b.s.confidence) return a.s.confidence === 'high' ? -1 : 1;
        const ca = created.get(a.s.sourceId) ?? '';
        const cb = created.get(b.s.sourceId) ?? '';
        if (ca !== cb) return ca < cb ? 1 : -1;
        if (a.s.promisedDate !== b.s.promisedDate) return a.s.promisedDate < b.s.promisedDate ? -1 : 1;
        return a.order - b.order;
      })
      .map((x) => x.s);
  } catch {
    return [];
  }
}
