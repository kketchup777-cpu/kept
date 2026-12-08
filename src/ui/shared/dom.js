/**
 * A ten-line DOM builder. The UI is small enough that a framework would cost more bytes than it
 * saves, and plain nodes keep the bundle inspectable inside Forge's CSP.
 *
 *   h('p', { class: 'muted' }, 'text', child)
 *
 * Attributes starting with `on` become listeners; `null`/`false` children are skipped; strings
 * are always inserted as text, never as HTML, so Jira content can't inject markup.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Replace the contents of `root` with `children`. */
export function mount(root, ...children) {
  root.replaceChildren();
  append(root, children);
}

/** "1 promise" / "2 promises". */
export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Seconds-ago phrase from two ISO timestamps; falls back to "just now". */
export function checkedPhrase(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'checked live against Jira';
  return `checked live against Jira in ${(ms / 1000).toFixed(1)} s`;
}

/**
 * Copies text with the async clipboard API, falling back to a selected textarea; Forge iframes
 * may deny clipboard-write, so the caller always gets a truthful result to report.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { 'aria-hidden': 'true', style: { position: 'fixed', opacity: '0' } });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}
