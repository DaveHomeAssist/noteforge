// NoteForge's own YAML (src/utils/yaml.js) against the `yaml` package it replaced:
// reading, writing, and changing one property without touching the others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from 'yaml';
import { editYaml, placeOf, readYaml, writeYaml } from '../src/utils/yaml.js';

const OPTIONS = {
  version: '1.2',
  schema: 'core',
  customTags: [],
  merge: false,
  resolveKnownTags: false,
  strict: true,
  stringKeys: true,
  uniqueKeys: true,
  logLevel: 'silent',
};

function random(seed) {
  let state = seed;
  const next = (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
  return Object.assign(next, { of: (list) => list[next(list.length)] });
}

/** A value as text that keeps the order of keys and tells -0, NaN and maps apart. */
const seen = (value) =>
  JSON.stringify(value, (_, held) => {
    if (held instanceof Map) return { map: [...held] };
    return typeof held === 'number' && (!Number.isFinite(held) || Object.is(held, -0)) ? `number ${held}` : held;
  });
const asMap = (value) => {
  if (Array.isArray(value)) return value.map(asMap);
  return value && typeof value === 'object'
    ? new Map(Object.entries(value).map(([key, held]) => [key, asMap(held)]))
    : value;
};

function library(source) {
  const document = parseDocument(source, OPTIONS);
  if (document.errors.length || document.warnings.some((warning) => warning.code === 'TAG_RESOLVE_FAILED')) return null;
  try {
    return seen(document.toJS({ mapAsMap: true, maxAliasCount: 20 }));
  } catch {
    return null;
  }
}
function ours(source) {
  try {
    return seen(readYaml(source, { maxAliasCount: 20 }).value);
  } catch (error) {
    assert.ok(error.code, `${error.stack}\n${source}`);
    return null;
  }
}

const SCALARS =
  'a|b c|1|-2.5|true|null|~||"q"|\'s\'\'q\'|"a\\nb"|x: y|http://a.b/c|a#b|a #c|- x|[a, b]|[1, "x", [y]]|{a: 1, b: [2]}|{}|[]|&k v|*k|@at|`t`|%p|2024-01-02|0x1F|0o17|1e3|.5|+.inf|!t x|"multi|c"|[a,| b]|: x|a:b|"k":v|[a: b]|"x" y|é ü|a, b|- - x|-|- k: v|...|---x'
    .split('|')
    .concat('|', '>', '|-', '>+', '? k');
const KEYS = ['a', 'b', 'c', '"k q"', "'s'", 'tags', '1', 'long key', '? x', 'é'];

test('reading agrees with the yaml package on 40,000 generated documents', () => {
  const pick = random(20261224);
  let both = 0;
  let refused = 0;
  for (let n = 0; n < 40_000; n += 1) {
    let source = '';
    for (let line = pick(6); line >= 0; line -= 1) {
      const indent = ' '.repeat(pick.of([0, 0, 0, 0, 2, 2, 4, 1, 3]));
      const kind = pick(10);
      if (kind < 5) source += `${indent}${pick.of(KEYS)}:${pick.of([' ', ' ', ' ', '  ', ''])}${pick.of(SCALARS)}`;
      else if (kind < 7) source += `${indent}- ${pick.of(SCALARS)}`;
      else if (kind < 8) source += `${indent}# note`;
      else if (kind < 9) source += indent + pick.of(SCALARS);
      if (pick(12)) source += '\n';
    }
    const want = library(source);
    const got = ours(source);
    if (want === null) assert.equal(got, null, `read what the package refuses: ${JSON.stringify(source)}`);
    else if (got === null) refused += 1;
    else {
      assert.equal(got, want, JSON.stringify(source));
      both += 1;
    }
  }
  assert.ok(both > 8_000, `${both} documents read by both`);
  // `? ` keys with a list or a map as their value are the one thing left out.
  assert.ok(refused < both / 50, `${refused} refused that the package reads`);
});

const TEXTS =
  'a|plain text|true|null|12|1e5|- dash|-dash|?|? q|a: b|a:b|a:|x #y|#c|#|it\'s|say "hi"|both \' and "| lead|trail ||~|[x]|{y|&a|*b|!c|>|%d|@e|`f`|2026-01-02|https://x.y/z?q=1&r#s|é ü 😀|tab\tin|line\nbreak|line\nbreak\n|\nstart|two\n\ngap\n\n|  deep\n in|back\\slash|a, b|: c|0x1|.5|-|---|...|\u2028x|\u0007|a\r|no|Yes|{{date}}|[[Note]]|\ufeffx'
    .split('|')
    .concat('|');
function someValue(pick, depth = 0) {
  const kind = pick(depth > 2 ? 6 : 9);
  if (kind < 4) return pick.of(TEXTS);
  if (kind < 5) return pick.of([0, 1, -2.5, 1e21, true, false, null]);
  if (kind < 6) return pick.of([[], {}]);
  const inside = () => Array.from({ length: 1 + pick(3) }, () => someValue(pick, depth + 1));
  if (kind < 8) return inside();
  return Object.fromEntries(
    inside().map((held) => [pick.of(TEXTS.filter((text) => text && !/^\d+$/.test(text))), held]),
  );
}

test('what is written reads back the same, here and in the yaml package', () => {
  const pick = random(7);
  for (let n = 0; n < 15_000; n += 1) {
    const value = { k: someValue(pick), 'x: y': someValue(pick, 1) };
    const source = writeYaml(value);
    const want = seen(asMap(value));
    assert.equal(ours(source), want, source);
    assert.equal(library(source), want, source);
  }
});

test('changing one property leaves the lines of every other as they were', () => {
  const pick = random(11);
  const HELD =
    "x@1@\"q\" # keep@'s''q'@[a, b]  # c@@|\n  lit\n  two@>-\n  fold\n\n  x@\n  - a\n  - b # c@\n- z\n- y@\n  m: 1\n  n: [2]@plain\n  more@{a: 1,\n   b: 2}@&anch v".split(
      '@',
    );
  for (let n = 0; n < 15_000; n += 1) {
    const parts = ['one', 'two', '"th ree"', 'four'].slice(0, 1 + pick(4)).map((name) => {
      const held = pick.of(HELD);
      return { name: name.replace(/"/g, ''), text: `${name}:${held && held[0] !== '\n' ? ' ' : ''}${held}\n` };
    });
    const source = parts.map((part) => part.text).join('');
    const target = pick.of([...parts.map((part) => part.name), 'new']);
    const want = new Map(readYaml(source).value);
    let edited;
    if (pick(4)) {
      const value = someValue(pick, 1);
      want.set(target, asMap(value));
      edited = editYaml(source, target, value);
    } else {
      want.delete(target);
      edited = editYaml(source, target, undefined);
    }
    assert.equal(seen(readYaml(edited).value), seen(want), `${source}\n=> ${edited}`);
    for (const part of parts)
      if (part.name !== target) assert.ok(edited.includes(part.text), `${source}\n=> ${edited}`);
  }
});

test('renaming keeps the value, its comment and its place', () => {
  assert.equal(
    editYaml('a: 1 # one\n"b": [x,  y] # two\nc: 3\n', 'b', null, { rename: 'b: 2' }),
    'a: 1 # one\n"b: 2": [x,  y] # two\nc: 3\n',
  );
});

test('comments, quotes and spacing around an edit stay', () => {
  const source = '# top\ntitle:   "Old"   # shown first\n\n# later\ntags: [a,b]\n';
  assert.equal(editYaml(source, 'title', 'New'), source.replace('Old', 'New'));
  assert.equal(editYaml(source, 'tags', ['c']), '# top\ntitle:   "Old"   # shown first\n\n# later\ntags:\n  - c\n');
  assert.equal(editYaml(source, 'title', undefined), '# top\n\n# later\ntags: [a,b]\n');
});

test('problems say where they are, and aliases cannot run away', () => {
  const where = (source) => {
    try {
      readYaml(source, { maxAliasCount: 20 });
    } catch (error) {
      return [error.code, placeOf(source, error.pos).line];
    }
    return null;
  };
  assert.deepEqual(where('a: 1\na: 2\n'), ['DUPLICATE_KEY', 2]);
  assert.deepEqual(where('a: 1\nb: !x 2\n'), ['TAG_RESOLVE_FAILED', 2]);
  assert.deepEqual(where('a: 1\nb: "open\n'), ['MISSING_CHAR', 2]);
  const bomb = 'a: &a [x, x]\nb: &b [*a, *a, *a]\nc: &c [*b, *b, *b]\nd: [*c, *c, *c]\n';
  assert.equal(where(bomb)[0], 'TOO_MANY_ALIASES');
  assert.equal(library(bomb), null);
  assert.deepEqual(where(`${'['.repeat(5000)}`), ['TOO_DEEP', 1]);
});
