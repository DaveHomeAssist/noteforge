// The editor core without a browser: inline tokens, format commands, our Markdown
// renderer against the library it replaced, and byte-preserving open and save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Marked } from 'marked';
import { closeBlocks, openBlocks } from '../src/utils/block-source.js';
import { parse } from '../src/utils/blocks.js';
import { splitFrontmatterSource } from '../src/utils/frontmatter-boundary.js';
import { inlineTokens, sourceOffset } from '../src/utils/inline.js';
import { addLink, hasMark, toggleMark } from '../src/utils/inline-format.js';
import { markdownHtml } from '../src/utils/markdown-html.js';
import { goldenSources } from './golden/sources.mjs';

const corpus = JSON.parse(readFileSync(new URL('./fixtures/nfm/corpus.json', import.meta.url), 'utf8'));
const cases = (Array.isArray(corpus) ? corpus : corpus.cases).filter((entry) => typeof entry.source === 'string');
const golden = await goldenSources();
const documents = [
  ...cases.map((entry) => ({ id: entry.id ?? entry.name, source: entry.source })),
  ...golden.map((entry) => ({ id: entry.slug, source: entry.source })),
];

/** The same numbers every run, so a failure can be repeated. */
function random(seed) {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * below);
  };
}

const outline = (source) => {
  const read = (tokens) =>
    tokens
      .map((token) =>
        token.children ? `${token.type}(${read(token.children)})` : source.slice(token.start, token.end),
      )
      .join('|');
  return read(inlineTokens(source));
};

test('inline tokens follow the CommonMark pairing rules and NoteForge marks', () => {
  for (const [source, expected] of [
    ['a **b** c', 'a |strong(b)| c'],
    ['***x***', 'em(strong(x))'],
    ['**ab*c***', 'strong(ab|em(c))'],
    ['a_b_c _d_', 'a_b_c |em(d)'],
    ['~~a~~ ==b c== a == b', 'del(a)| |mark(b c)| a == b'],
    ['<u>x **y**</u> <b>', 'tag(x |strong(y))| |<b>'],
    ['[t *e*](http://a.b "ti")', 'link(t |em(e))'],
    ['[a [b](c) d](e)', '[a |link(b)| d](e)'],
    ['`a **b**` \\*c\\*', '`a **b**`| |\\*|c|\\*'],
    ['see https://a.b/c_d). x@y.org!', 'see |https://a.b/c_d|). |x@y.org|!'],
    ['[[A|b]] ![[N#^x]]', '[[A|b]]| |![[N#^x]]'],
    ['**open', '**open'],
  ])
    assert.equal(outline(source), expected, source);
});

test('inline tokens always cover the source without a gap', () => {
  const pick = random(7);
  const alphabet = 'ab *_~=`[]()<>\\\n!&u/. $';
  for (let round = 0; round < 20000; round += 1) {
    const source = Array.from({ length: 1 + pick(24) }, () => alphabet[pick(alphabet.length)]).join('');
    const check = (tokens, start, end) => {
      let at = start;
      for (const token of tokens) {
        assert.equal(token.start, at, JSON.stringify(source));
        assert.ok(
          token.end > token.start && token.from >= token.start && token.to <= token.end,
          JSON.stringify(source),
        );
        if (token.children) check(token.children, token.from, token.to);
        at = token.end;
      }
      assert.equal(at, end, JSON.stringify(source));
    };
    check(inlineTokens(source), 0, source.length);
  }
});

test('a place in the text a reader sees leads back to the source', () => {
  const source = 'a **bold** [link](u) x';
  for (const [seen, offset] of [
    [0, 0],
    [2, 2],
    [3, 5],
    [6, 8],
    [8, 13],
    [13, 22],
  ])
    assert.equal(sourceOffset(inlineTokens(source), source, seen), offset, String(seen));
});

test('format commands add, remove, split and join marks', () => {
  const run = (marked, kind) => {
    const start = marked.indexOf('|');
    const end = marked.indexOf('|', start + 1) - 1;
    const source = marked.replaceAll('|', '');
    const next = toggleMark(source, start, end < 0 ? start : end, kind);
    return `${next.text.slice(0, next.start)}|${next.start === next.end ? '' : `${next.text.slice(next.start, next.end)}|`}${next.text.slice(next.end)}`;
  };
  for (const [kind, before, after] of [
    ['strong', 'a |bc| d', 'a **|bc|** d'],
    ['strong', 'a |**bc**| d', 'a |bc| d'],
    ['strong', '**ab |cd| ef**', '**ab** |cd| **ef**'],
    ['em', '**ab|c** d|e', '**ab*|c*** *d|*e'],
    ['em', 'a |b *c d* e| f', 'a *|b c d e|* f'],
    ['strong', 'a |b `c` d|', 'a **|b `c` d|**'],
    ['strong', '[li|nk](u) x|', '[li**|nk**](u) **x|**'],
    ['u', '<u>a |b| c</u>', '<u>a</u> |b| <u>c</u>'],
    ['code', '|a`b|', '``|a`b|``'],
    ['strong', '**ab|**', '**ab**|'],
    ['mark', 'a|', 'a==|=='],
  ])
    assert.equal(run(before, kind), after, `${kind} ${before}`);
  assert.equal(hasMark('**a** b', 0, 5, 'strong'), true);
  assert.equal(hasMark('**a** b', 0, 7, 'strong'), false);
  assert.equal(addLink('see this now', 4, 8, 'https://x.y').text, 'see [this](https://x.y) now');
});

test('our renderer matches marked on the corpus and on generated notes', () => {
  const marked = new Marked({ gfm: true, breaks: true });
  const normal = (html) =>
    html
      .replace(/[ \t]+(?=<|\n|$)/g, '')
      .replace(/(<br>|<p>|<li>)\s+/g, '$1')
      .replace(/>\s+</g, '><')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/\n(?=<)|(?<=>)\n/g, '')
      .trim();
  const same = (source) => normal(markdownHtml(source)) === normal(marked.parse(source));
  for (const { id, source } of documents) {
    if (
      source.includes('[[') ||
      splitFrontmatterSource(source).hasFrontmatter ||
      id === 'frontmatter-split-rejected-bom'
    )
      continue;
    assert.equal(normal(markdownHtml(source)), normal(marked.parse(source)), id);
  }
  // The one deliberate difference: NoteForge nests a list under "1." with two spaces.
  assert.equal(normal(markdownHtml('1. a\n  - b')), '<ol><li>a<ul><li>b</li></ul></li></ol>');
  const lines = [
    'a',
    'b **c** d',
    '',
    '',
    '- a',
    '- b',
    '  - c',
    '    more',
    '> q',
    '> - r',
    '```',
    'code',
    '# h',
    '---',
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
    '- [ ] t',
    '*e*',
    '`c`',
    '<details>',
    '</details>',
    'http://a.b',
    '[l](u)',
  ];
  const pick = random(11);
  let different = 0;
  for (let round = 0; round < 5000; round += 1)
    if (!same(Array.from({ length: 1 + pick(5) }, () => lines[pick(lines.length)]).join('\n'))) different += 1;
  assert.ok(different <= 40, `${different} of 5000 generated notes render differently`);
});

test('every corpus and golden note opens and saves byte for byte', () => {
  for (const { id, source } of documents) {
    const front = source.slice(0, splitFrontmatterSource(source).bodyStart ?? 0);
    if (!source.slice(front.length).trim()) continue;
    const first = openBlocks(source);
    const saved = front + closeBlocks(first.blocks, first);
    assert.equal(saved, source, id);
    const again = openBlocks(saved);
    assert.equal(front + closeBlocks(again.blocks, again), source, `${id}, reopened`);
  }
});

test('an edit changes its own block and nothing else', () => {
  let edits = 0;
  for (const { id, source } of documents) {
    const front = source.slice(0, splitFrontmatterSource(source).bodyStart ?? 0);
    const { blocks, ...rest } = openBlocks(source);
    for (const block of blocks) {
      if (!['paragraph', 'heading', 'bullet', 'todo', 'quote'].includes(block.type) || !block.text) continue;
      const before = block.text;
      block.text = `${before}Q`;
      const saved = front + closeBlocks(blocks, rest);
      assert.deepEqual(
        parse(saved.slice(front.length)).map((entry) => entry.text),
        blocks.map((entry) => entry.text),
        id,
      );
      block.text = before;
      assert.equal(front + closeBlocks(blocks, rest), source, `${id}, undone`);
      edits += 1;
    }
  }
  assert.ok(edits > 100);
});

test('moving and removing blocks never joins two of them', () => {
  const source = '# Title\ntext\n- a\n- b\n\n\n3. c\n~~~\nx\n~~~\n```\nopen';
  const count = openBlocks(source).blocks.length;
  for (let from = 0; from < count; from += 1)
    for (let to = 0; to < count; to += 1) {
      const { blocks, ...rest } = openBlocks(source);
      blocks.splice(to, 0, ...blocks.splice(from, 1));
      assert.deepEqual(
        parse(closeBlocks(blocks, rest)).map((entry) => [entry.type, entry.text]),
        blocks.map((entry) => [entry.type, entry.text]),
        `${from} to ${to}`,
      );
    }
});
