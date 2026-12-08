/**
 * Atlassian Document Format → plain text, for reading comments and descriptions.
 *
 * Block nodes (paragraph, heading, listItem, codeBlock, table cells …) become separate lines;
 * inline nodes are concatenated. Mentions, emoji, status lozenges and date nodes keep their
 * visible text so the promise parser sees what a human sees. Never throws.
 */

const MAX_DEPTH = 64;

function attr(node: Record<string, unknown>, key: string): string {
  const attrs = node.attrs;
  if (!attrs || typeof attrs !== 'object') return '';
  const v = (attrs as Record<string, unknown>)[key];
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/** ADF `date` nodes store a UTC epoch-millisecond timestamp; render it as an ISO day. */
function dateNodeText(node: Record<string, unknown>): string {
  const ms = Number(attr(node, 'timestamp'));
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

/** Text of an inline node, or null when the node is a block. */
function inlineText(node: Record<string, unknown>): string | null {
  switch (node.type) {
    case 'text':
      return typeof node.text === 'string' ? node.text : '';
    case 'hardBreak':
      return '\n';
    case 'mention': {
      const t = attr(node, 'text');
      return t || (attr(node, 'id') ? '@user' : '');
    }
    case 'emoji':
      return attr(node, 'text') || attr(node, 'shortName');
    case 'status':
      return attr(node, 'text');
    case 'date':
      return dateNodeText(node);
    case 'inlineCard':
      return attr(node, 'url');
    default:
      return null;
  }
}

function render(node: unknown, depth: number, lines: string[], current: { text: string }): void {
  if (depth > MAX_DEPTH || !node || typeof node !== 'object') return;
  const n = node as Record<string, unknown>;
  const inline = inlineText(n);
  if (inline !== null) {
    current.text += inline;
    return;
  }
  // Block node: flush what came before, render children, flush again.
  const flush = () => {
    if (current.text.trim() !== '') lines.push(current.text.trim());
    current.text = '';
  };
  flush();
  if (Array.isArray(n.content)) {
    for (const child of n.content) render(child, depth + 1, lines, current);
  }
  flush();
}

/**
 * Convert an ADF document (or any ADF node) to plain text, one block per line (`\n`-separated).
 * Strings pass through unchanged; null/garbage yields ''.
 */
export function adfToText(doc: unknown): string {
  if (typeof doc === 'string') return doc;
  try {
    const lines: string[] = [];
    const current = { text: '' };
    render(doc, 0, lines, current);
    if (current.text.trim() !== '') lines.push(current.text.trim());
    return lines.join('\n');
  } catch {
    return '';
  }
}
