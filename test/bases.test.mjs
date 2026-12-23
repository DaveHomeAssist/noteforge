// Q-016: filters beyond "is", and Obsidian Bases files in and out.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyView,
  collectionMembers,
  createCollection,
  createRow,
  createView,
  filterProblem,
  readCollection,
  readView,
  resolvePeriod,
  viewFields,
} from '../src/utils/collections.js';
import { exportBase, importBase, readBase } from '../src/utils/bases.js';
import { openVault } from './support/node-vault.mjs';

const rows = [
  ['Mixer', { Price: 900, Kind: 'Audio', Due: '2026-12-25', Tags: ['foh'] }],
  ['Projector', { Price: 4000, Kind: 'Video', Due: '2026-12-01', Spare: true }],
  ['Cable', { Price: 12, Kind: 'Audio', Due: '2027-01-10/2027-02-01' }],
  ['Unknown', {}],
].map(([title, fields], i) => ({ id: String(i), title, fields }));
const collection = {
  schema: [
    { name: 'Price', type: 'number', options: [] },
    { name: 'Kind', type: 'select', options: [] },
    { name: 'Due', type: 'date-range', options: [] },
  ],
};
const pick = (...filters) => applyView(rows, { filters, sorts: [] }, collection).map((r) => r.title);

test('comparisons, groups, formulas and unknown entries filter as they read', () => {
  assert.deepEqual(pick({ property: 'Price', op: 'gte', values: ['900'] }), ['Mixer', 'Projector']);
  assert.deepEqual(pick({ property: 'Price', op: 'lt', values: ['1,000'] }), ['Cable', 'Mixer']);
  assert.deepEqual(pick({ property: 'Due', op: 'lt', values: ['2026-12-20'] }), ['Projector']);
  assert.deepEqual(pick({ property: 'Due', op: 'within', values: ['2027-01-15'] }), ['Cable']);
  assert.deepEqual(
    pick({
      any: [
        { property: 'Kind', op: 'equals', values: ['Video'] },
        {
          all: [
            { property: 'Kind', op: 'equals', values: ['Audio'] },
            { property: 'Price', op: 'lt', values: ['100'] },
          ],
        },
      ],
    }),
    ['Cable', 'Projector'],
  );
  assert.deepEqual(pick({ formula: 'Price * 2 > 5000' }), ['Projector']);
  assert.deepEqual(pick({ property: 'Tags', op: 'not_contains', values: ['foh'] }), ['Cable', 'Projector', 'Unknown']);
  // Not finished, or from a newer version: every row stays, and the panel says why.
  assert.equal(pick({ property: 'Price', op: 'gt', values: ['lots'] }).length, 4);
  assert.match(filterProblem({ property: 'Price', op: 'gt', values: ['lots'] }), /number/);
  assert.equal(pick({ raw: { near: 'x' } }).length, 4);
});

test('relative periods follow the calendar', () => {
  const on = '2026-12-23';
  assert.deepEqual(resolvePeriod('this week', on), ['2026-12-20', '2026-12-26']);
  assert.deepEqual(resolvePeriod('last month', on), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(resolvePeriod('next year', on), ['2027-01-01', '2027-12-31']);
  assert.deepEqual(resolvePeriod('past 7 days', on), ['2026-12-17', '2026-12-23']);
  assert.deepEqual(resolvePeriod('next 1 month', on), ['2026-12-23', '2027-01-22']);
  assert.equal(resolvePeriod('past 0 days', on), null);
  assert.equal(resolvePeriod('someday', on), null);
});

async function gear() {
  const { db } = await openVault();
  const home = await createCollection(db, {
    title: 'Gear "A"',
    schema: [
      { name: 'Unit price', type: 'number' },
      { name: 'Count', type: 'number' },
      { name: 'Kind', type: 'select', options: ['Audio', 'Video'] },
      { name: 'Due', type: 'date' },
      { name: 'Value', type: 'formula', formula: 'prop("Unit price") * Count' },
    ],
  });
  await createView(db, home.id, {
    title: 'Needs work',
    type: 'board',
    filters: [
      {
        any: [
          { property: 'Kind', op: 'equals', values: ['Audio', 'Video'] },
          { property: 'Unit price', op: 'gt', values: ['10'] },
        ],
      },
      { property: 'Due', op: 'within', values: ['this week'] },
      { formula: 'Count > 2 and not empty(Kind)' },
      { near: 'kept' },
    ].map((f) => (f.near ? { raw: f } : f)),
    sorts: [{ property: 'Unit price', direction: 'desc' }],
    groupBy: 'Kind',
    dateBy: 'Due',
    columns: ['Count', 'Value'],
    hidden: ['Unit price', 'Due'],
    collapsed: ['Video'],
    widths: { Count: 120 },
  });
  await db.flush();
  return { db, home };
}

test('a .base file NoteForge wrote comes back with nothing lost', async () => {
  const { db, home } = await gear();
  const file = await exportBase(db, home.id);
  assert.match(file.warnings.join('\n'), /is a board, which Obsidian shows as a table/);
  assert.equal(file.name, 'Gear "A".base');
  assert.match(file.text, /file\.inFolder\("Gear \\?"A/);
  assert.match(file.text, /note\["Unit price"\] \* note\.Count/);
  const other = await openVault();
  const result = await importBase(other.db, file.text, { title: 'Copy' });
  assert.deepEqual([result.views, result.formulas], [1, 1]);
  const copy = await readCollection(other.db.getNote(result.collectionId));
  assert.deepEqual(copy.schema, (await readCollection(db.getNote(home.id))).schema);
  const [before] = (await collectionMembers(db, home.id)).views;
  const after = await readView(other.db.getNote(result.viewId));
  assert.deepEqual(viewFields(after), viewFields(before));
});

test('a view edited in Obsidian wins over what NoteForge remembered', async () => {
  const { db, home } = await gear();
  const { text } = await exportBase(db, home.id);
  const { views } = await readBase(text);
  assert.equal(views[0].type, 'table');
  const edited = text.replace('direction: DESC', 'direction: ASC');
  assert.notEqual(edited, text);
  const other = await openVault();
  const { viewId } = await importBase(other.db, edited);
  const view = await readView(other.db.getNote(viewId));
  assert.equal(view.sorts[0].direction, 'asc');
  assert.deepEqual([view.type, view.dateBy], ['board', 'Due']);
});

test('a file written by hand for Obsidian becomes views, and says what it left out', async () => {
  const source = `
filters:
  or:
    - file.hasTag("book")
    - status != "done"
formulas:
  ppu: "(price / age).toFixed(2)"
  odd: 'link("x").linksTo(file)'
properties:
  status:
    displayName: Status
views:
  - type: cards
    name: Shelf
    limit: 10
    filters:
      and:
        - 'price > 2.1'
        - note["due date"] == today() + "7d"
        - not:
            - author.isEmpty()
            - 'tags.contains("old")'
    groupBy:
      property: note.author
      direction: DESC
    order:
      - file.name
      - author
      - formula.ppu
    sort:
      - property: price
        direction: DESC
  - type: map
    name: Where
`;
  const { db } = await openVault();
  const result = await importBase(db, source, { title: 'Books' });
  const { views } = await collectionMembers(db, result.collectionId);
  const shelf = views.find((v) => v.title === 'Shelf');
  assert.equal(shelf.type, 'gallery');
  assert.equal(shelf.groupBy, 'author');
  assert.deepEqual(shelf.columns, ['Title', 'author', 'ppu']);
  assert.deepEqual(shelf.filters, [
    { property: 'status', op: 'not_equals', values: ['done'] },
    { property: 'price', op: 'gt', values: ['2.1'] },
    { property: 'due date', op: 'within', values: ['today+7d'] },
    { property: 'author', op: 'not_empty', values: [] },
    { property: 'tags', op: 'not_contains', values: ['old'] },
  ]);
  const text = result.warnings.join('\n');
  for (const part of ['hasTag', 'odd', 'row limit', 'map views']) assert.match(text, new RegExp(part));
  const { schema } = await readCollection(db.getNote(result.collectionId));
  assert.equal(schema.find((c) => c.name === 'ppu').type, 'formula');
});

test('importing into a collection adds and never replaces', async () => {
  const { db, home } = await gear();
  await createRow(db, home.id, { title: 'Desk', fields: { Count: 1 } });
  const before = (await readCollection(db.getNote(home.id))).schema;
  const result = await importBase(db, 'formulas:\n  Value: 1 + 1\nviews:\n  - type: table\n    name: Needs work\n', {
    collectionId: home.id,
  });
  assert.deepEqual((await readCollection(db.getNote(home.id))).schema, before);
  assert.match(result.warnings[0], /Value already exists/);
  assert.equal(db.getNote(result.viewId).title, 'Needs work 2');
  await assert.rejects(importBase(db, 'just text'), /readable/);
  await assert.rejects(importBase(db, 'a: &a [x]\nb: *a\nviews: [*a, *a]'), /./);
});
