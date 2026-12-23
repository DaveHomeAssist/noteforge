// Block records (schema v7): a note's body as typed blocks with permanent IDs,
// and Markdown as an exact projection of them. Contract:
// docs/architecture/record_model_v7.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkRecord, parseRecord, projectRecord, resolveBlock } from '../src/core/note-record.js';
import { parse } from '../src/utils/blocks.js';
import { goldenSources, stripBlocks } from './golden/sources.mjs';
import { randomMarkdown, seededRandom } from './support/random-markdown.mjs';

const corpus = JSON.parse(readFileSync(new URL('./fixtures/nfm/corpus.json', import.meta.url), 'utf8'));
const golden = await goldenSources();

const counter = () => {
  let n = 0;
  return () => `b${++n}`;
};
const record = (source, prev = null) => parseRecord(source, { prev, newId: counter() });
const ids = (rec) => rec.blocks.map((block) => block.id);

for (const { slug, source } of golden)
  test(`golden note projects byte for byte: ${slug}`, () => {
    const rec = record(source);
    assert.equal(projectRecord(rec), source);
    assert.deepEqual(checkRecord(rec), []);
  });

for (const entry of corpus.cases)
  test(`NFM corpus case projects byte for byte: ${entry.id}`, () => {
    const rec = record(entry.source);
    assert.equal(projectRecord(rec), entry.source);
    assert.deepEqual(checkRecord(rec), []);
  });

test('1,000 random notes project byte for byte, including CRLF, mixed newlines and odd spacing', () => {
  const random = seededRandom(20261223);
  for (let index = 0; index < 1000; index++) {
    const source = randomMarkdown(random);
    const rec = record(source);
    assert.equal(projectRecord(rec), source, `note ${index}: ${JSON.stringify(source)}`);
    assert.deepEqual(checkRecord(rec), [], `note ${index}: ${JSON.stringify(source)}`);
  }
});

test('blocks carry the same type, text and meta the editor parses', () => {
  const source = '# Title\n\n- a\n- [x] b\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nx\n```';
  assert.deepEqual(stripBlocks(record(source).blocks), stripBlocks(parse(source)));
});

test('every block type gets an ID, unique within the note', () => {
  const source = [
    'para',
    '# h',
    '#### deep',
    '- b',
    '1. n',
    '- [ ] t',
    '> q',
    '---',
    '@date(2026-12-23)',
    '![a](b.png)',
    '```\nc\n```',
    '| a |\n| --- |',
    '<details>\n<summary>s</summary>\n</details>',
  ].join('\n\n');
  const rec = record(source);
  assert.deepEqual([...new Set(rec.blocks.map((block) => block.type))].sort(), [
    'bullet',
    'code',
    'date',
    'divider',
    'heading',
    'image',
    'numbered',
    'paragraph',
    'quote',
    'raw',
    'table',
    'todo',
  ]);
  assert.ok(ids(rec).every(Boolean));
  assert.equal(new Set(ids(rec)).size, rec.blocks.length);
});

test('canonical Markdown stores no spelling overrides', () => {
  const rec = record('# Title\n\nPara\n\n- a\n- b\n\n1. x\n2. y');
  assert.ok(rec.blocks.every((block) => !('raw' in block) && !('gap' in block)));
  assert.ok(!('tail' in rec) && !('eol' in rec));
});

test('a fully CRLF note stores its newline style once, not once per block', () => {
  const source = '# T\r\n\r\n> a\r\n> b\r\n\r\n- x\r\n';
  const rec = record(source);
  assert.equal(rec.eol, '\r\n');
  assert.ok(rec.blocks.every((block) => !('raw' in block) && !('gap' in block)));
  assert.equal(projectRecord(rec), source);
});

test('generated IDs never leak into Markdown', () => {
  const source = 'One\n\nTwo ^two';
  const rec = record(source);
  assert.equal(projectRecord(rec), source);
  assert.equal(rec.blocks[1].id, 'two', 'a block first seen with an anchor takes it as its ID');
  assert.equal(rec.blocks[1].meta.blockId, 'two');
});

test('duplicate anchors stay in the source but only the first owns the ID', () => {
  const rec = record('One ^same\n\nTwo ^same');
  assert.equal(rec.blocks[0].id, 'same');
  assert.notEqual(rec.blocks[1].id, 'same');
  assert.equal(projectRecord(rec), 'One ^same\n\nTwo ^same');
});

test('a generated ID never takes an anchor used later in the note', () => {
  const rec = parseRecord('One\n\nTwo ^b1', { newId: counter() });
  assert.deepEqual(ids(rec), ['b2', 'b1']);
});

test('IDs survive edits, inserts, moves and type changes', () => {
  const before = record('# Head\n\nAlpha\n\nBeta\n\nGamma');
  const [head, alpha, beta, gamma] = ids(before);
  const at = (source) => ids(parseRecord(source, { prev: before, newId: counter0() }));
  function counter0() {
    let n = 0;
    return () => `new${++n}`;
  }
  assert.deepEqual(at('# Head\n\nAlpha edited\n\nBeta\n\nGamma'), [head, alpha, beta, gamma]);
  assert.deepEqual(at('# Head\n\nAlpha\n\nInserted\n\nBeta\n\nGamma'), [head, alpha, 'new1', beta, gamma]);
  assert.deepEqual(at('# Head\n\nGamma\n\nAlpha\n\nBeta'), [head, gamma, alpha, beta]);
  assert.deepEqual(at('# Head\n\n## Alpha\n\nBeta\n\nGamma'), [head, alpha, beta, gamma]);
  assert.deepEqual(at('# Head\n\nBeta\n\nGamma'), [head, beta, gamma]);
});

test('identical blocks keep their order and never share an ID', () => {
  const before = record('- x\n- x\n- x');
  const after = parseRecord('- x\n- x\n- x\n- x', { prev: before, newId: () => 'fresh' });
  assert.deepEqual(ids(after), [...ids(before), 'fresh']);
});

test('a block that later gains an anchor keeps its ID, and both names resolve', () => {
  const before = record('Alpha\n\nBeta');
  const after = parseRecord('Alpha ^link\n\nBeta', { prev: before, newId: () => 'unused' });
  assert.deepEqual(ids(after), ids(before));
  assert.equal(resolveBlock(after, 'link').block, after.blocks[0]);
  assert.equal(resolveBlock(after, before.blocks[0].id).block, after.blocks[0]);
  assert.equal(resolveBlock(after, 'nope').status, 'missing');
});

test('resolving a duplicate anchor reports it instead of guessing', () => {
  assert.equal(resolveBlock(record('One ^same\n\nTwo ^same'), '^same').status, 'duplicate');
});

test('a structural edit drops the old spelling and keeps every other byte', () => {
  const source = '* one\n* two\n\n\n\nText   \n';
  const rec = record(source);
  const edited = structuredClone(rec);
  edited.blocks[0].text = 'ONE';
  delete edited.blocks[0].raw;
  assert.equal(projectRecord(edited), '- ONE\n* two\n\n\n\nText   \n');
});

test('numbered items renumber when a neighbour is removed, unless their number was written by hand', () => {
  const rec = record('1. a\n2. b\n3. c');
  rec.blocks.splice(1, 1);
  assert.equal(projectRecord(rec), '1. a\n2. c');
  assert.equal(projectRecord(record('3. a\n7. b')), '3. a\n7. b');
});

test('frontmatter keeps its exact bytes and is not a block', () => {
  const source = '---\n# note\nstatus:   "Open"\n---\n\nBody';
  const rec = record(source);
  assert.equal(rec.front.src, '---\n# note\nstatus:   "Open"\n---\n');
  assert.equal(rec.blocks.length, 1);
  assert.equal(projectRecord(rec), source);
});

test('unchanged frontmatter keeps its typed properties; changed frontmatter waits for typing', () => {
  const before = record('---\na: 1\n---\nBody');
  before.front.props = [{ key: 'a', type: 'number', value: 1 }];
  const same = parseRecord('---\na: 1\n---\nBody two', { prev: before });
  assert.deepEqual(same.front, before.front);
  const changed = parseRecord('---\na: 2\n---\nBody', { prev: before });
  assert.ok(!('props' in changed.front));
});

test('an empty note has no blocks and stays empty', () => {
  for (const source of ['', '\n\n', '   ']) {
    const rec = record(source);
    assert.deepEqual(rec.blocks, []);
    assert.equal(projectRecord(rec), source);
  }
});

test('checkRecord names damage instead of accepting it', () => {
  const rec = record('One\n\nTwo');
  const broken = structuredClone(rec);
  broken.blocks[1].id = broken.blocks[0].id;
  assert.match(checkRecord(broken).join(), /duplicate block ID/);
  const lying = structuredClone(rec);
  lying.blocks[0].raw = 'Something else';
  assert.match(checkRecord(lying).join(), /does not match its source/);
  assert.match(checkRecord({ v: 9, blocks: [] }).join(), /version/);
  assert.match(checkRecord(null).join(), /missing/);
});

test('records are plain JSON', () => {
  const rec = record(golden[1].source);
  assert.deepEqual(JSON.parse(JSON.stringify(rec)), rec);
});
