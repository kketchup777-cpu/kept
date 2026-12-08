import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText } from '../src/core/adf';
import { suggestPromises } from '../src/core/parser';

const DOC = {
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: 'abc123', text: '@Dana' } },
        { type: 'text', text: ' confirmed with ACME: ' },
        { type: 'text', text: "we'll ship", marks: [{ type: 'strong' }] },
        { type: 'text', text: ' in 4.2, by ' },
        { type: 'text', text: 'December 15', marks: [{ type: 'em' }, { type: 'link', attrs: { href: 'https://example.invalid' } }] },
        { type: 'text', text: '.' },
        { type: 'hardBreak' },
        { type: 'text', text: 'Second line ' },
        { type: 'emoji', attrs: { shortName: ':tada:', text: '🎉' } },
      ],
    },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first item' }] }] },
        {
          type: 'listItem',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'second item' }] },
            {
              type: 'bulletList',
              content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nested item' }] }] }],
            },
          ],
        },
      ],
    },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Due ' }, { type: 'date', attrs: { timestamp: '1797292800000' } }] },
    { type: 'paragraph', content: [] },
    { type: 'rule' },
  ],
};

test('adfToText flattens a nested ADF document', () => {
  assert.equal(
    adfToText(DOC),
    [
      "@Dana confirmed with ACME: we'll ship in 4.2, by December 15.",
      'Second line 🎉',
      'first item',
      'second item',
      'nested item',
      'Due 2026-12-15',
    ].join('\n'),
  );
});

test('adfToText passes strings through and never throws on garbage', () => {
  assert.equal(adfToText('plain text'), 'plain text');
  assert.equal(adfToText(null), '');
  assert.equal(adfToText(42), '');
  assert.equal(adfToText({ type: 'doc', content: 'nope' }), '');
  assert.equal(adfToText({ type: 'doc', content: [null, 1, { type: 'text', text: 5 }, { type: 'date', attrs: { timestamp: 'x' } }] }), '');
  let deep: Record<string, unknown> = { type: 'text', text: 'bottom' };
  for (let i = 0; i < 10_000; i++) deep = { type: 'paragraph', content: [deep] };
  assert.equal(adfToText(deep), '', 'depth is capped instead of overflowing the stack');
});

test('ADF comment text feeds the parser', () => {
  const [s] = suggestPromises(
    [{ id: 'c1', kind: 'comment', createdDate: '2026-12-01', text: adfToText(DOC) }],
    [{ id: 'v42', name: '4.2', releaseDate: '2026-12-15', released: false }],
  );
  assert.equal(s.promisedDate, '2026-12-15');
  assert.equal(s.version?.name, '4.2');
  assert.equal(s.confidence, 'high');
});
