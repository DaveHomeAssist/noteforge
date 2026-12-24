import assert from 'node:assert/strict';
import test from 'node:test';
import { readComments, splitComments, writeComments } from '../src/utils/block-comments.js';
import { replaceBlock } from '../src/utils/block-links.js';
import { makeCallout, makeColumns, makeToggle, nestOf } from '../src/utils/block-nest.js';
import { closeBlocks, openBlocks } from '../src/utils/block-source.js';
import { mathHtml } from '../src/utils/math.js';

const comments = [
  { block: 'a1', at: '2026-12-24T09:15:00Z', text: 'x -- y\nz --> &amp; <b>' },
  { block: 'b-2', at: '2026-12-24T09:16:00Z', text: 'two' },
];

test('comments are kept as lines at the end of the note and read back', () => {
  for (const body of ['', 'Hello', 'Hello\n', '# A\r\n\r\ntext\r\n']) {
    const source = body + writeComments(comments);
    const split = splitComments(source);
    assert.equal(split.body, body);
    assert.equal(split.body + split.comments, source);
    assert.deepEqual(readComments(split.comments), comments);
  }
});

test('only whole comment lines at the end count as comments', () => {
  const line = writeComments([comments[1]]);
  for (const source of [
    `${line}\n\ntext after`,
    'text <!-- comment ^b 2026-12-24T09:16:00Z: inline -->',
    'text\n\n<!-- comment ^b yesterday: no date -->',
    'text\n\n<!-- comment on the text -->',
  ])
    assert.deepEqual(splitComments(source), { body: source, comments: '' });
  const crlf = 'a\r\n\r\n<!-- comment ^b 2026-12-24T09:16:00Z: two -->\r\n';
  assert.equal(splitComments(crlf).body, 'a');
  assert.equal(readComments(splitComments(crlf).comments).length, 1);
});

test('replaceBlock changes one block by its ID and nothing else', () => {
  const source = '# Top\r\n\r\n* one\r\n* shared ^abc\r\n\r\n\r\nlast  \r\n';
  assert.equal(replaceBlock(source, 'abc', '- new text'), source.replace('* shared ^abc', '- new text ^abc'));
  assert.equal(replaceBlock(source, '^abc', '- new text'), replaceBlock(source, 'abc', '- new text'));
  assert.equal(replaceBlock(source, 'nope', 'x'), null);
});

/** Open every block inside every block, close them again, and build the note back. */
function reopen(markdown, options) {
  const open = openBlocks(markdown, options);
  for (const block of open.blocks) {
    const nest = nestOf(block);
    if (nest) assert.equal(nest.build(nest.parts.map((part) => reopen(part, { inside: true }))), block.text);
  }
  assert.equal(closeBlocks(open.blocks, open), markdown);
  return markdown;
}

test('blocks that hold blocks open and close without changing a byte', () => {
  for (const source of [
    '> [!warning] Title\n>\n> - one\n>   - two\n>\n> text\n',
    '<details>\n<summary>More</summary>\n\ntext\n\n- item\n\n</details>\n',
    '- item\n\n  under it\n\n  ```js\n  code\n\n  - no item\n  ```\n- next\n',
    '1. one\r\n\r\n   under\r\n\r\n2. two\r\n',
    makeColumns(['a\n\nb', '```\n:::\n```']),
    'plain\n\n\n* list\n',
  ])
    reopen(source);
});

test('10,000 generated notes with nested blocks keep every byte', () => {
  const lines =
    '- a|  - b|  kid|   kid3|1. n|2. m|||> q|> - l|> [!note] x|> [!tip]|<details>|<summary>T</summary>|</details>|::: columns|::: column|:::|```|  ```|    deep|text|\ttab|  > iq|# h'.split(
      '|',
    );
  let seed = 7;
  const next = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  for (let i = 0; i < 10_000; i += 1) {
    const source = Array.from({ length: 2 + next(9) }, () => lines[next(lines.length)]).join(next(12) ? '\n' : '\r\n');
    if (source.trim()) reopen(source, { inside: true });
  }
});

test('made containers are read as the containers they are', () => {
  for (const [type, text, kind] of [
    ['quote', makeCallout('Title\n\n- two', 'tip'), 'callout'],
    ['raw', makeToggle('A & <b>', 'text\n\n> quote', true), 'toggle'],
    ['raw', makeColumns(['left', '- right\n\ntext']), 'columns'],
  ]) {
    const { blocks } = openBlocks(closeBlocks([{ id: 'x', type, text, meta: {} }]));
    assert.equal(blocks.length, 1, text);
    assert.equal(nestOf(blocks[0]).kind, kind);
  }
});

test('formulas become MathML, and text in them stays text', () => {
  assert.match(mathHtml('\\frac12 + x_1^2', true), /<mfrac><mn>1<\/mn><mn>2<\/mn><\/mfrac>/);
  assert.match(mathHtml('\\sqrt[3]{x}', false), /<mroot>/);
  assert.match(mathHtml('\\begin{matrix}a&b\\\\c&d\\end{matrix}', true), /<mtable/);
  const html = mathHtml('\\text{<img src=x onerror=alert(1)>}', true);
  assert.doesNotMatch(html, /<img/);
  assert.match(mathHtml('\\nosuchcommand{a}', true), /<math/);
});
