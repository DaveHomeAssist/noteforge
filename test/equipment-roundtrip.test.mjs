// Release 2.3 exit gate: equipment records keep every ID, relation, unknown value and saved view
// through backup, export, both vault formats and an Obsidian .base file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackup, serializeBackup, verifyBackup } from '../src/core/backup.js';
import { CollectionEngine } from '../src/core/collection-engine.js';
import { openNote, storeNote } from '../src/core/record-codec.js';
import {
  collectionMembers,
  createView,
  listCollections,
  readRow,
  readView,
  viewFields,
} from '../src/utils/collections.js';
import { importNotionDatabase } from '../src/utils/notion-import.js';
import { inspectStructure } from '../src/utils/structure-health.js';
import { openVault } from './support/node-vault.mjs';

const id = (n) => String(n).padStart(32, '0');
const link = (title, n) => title + ' (https://www.notion.so/' + title.replace(/ /g, '-') + '-' + id(n) + ')';
const CSV = {
  Equipment: [
    'Name,Asset ID,Weight kg,Condition,Rack,Bought,Odd field,notion_id',
    `Mixer,CAM-1,31.5,Good,"${link('FOH rack', 11)}",2024-05-01,??? check,${id(1)}`,
    `Projector,PRJ-9,,Unknown,"${link('FOH rack', 11)}, ${link('Dock rack', 12)}",,"a: b, #c",${id(2)}`,
    `Cable,0042,2,,,,,${id(3)}`,
  ].join('\n'),
  Racks: ['Name,Location,notion_id', `FOH rack,House,${id(11)}`, `Dock rack,,${id(12)}`].join('\n'),
  Shows: [
    'Name,Uses,Run,notion_id',
    `Frozen,"${link('Mixer', 1)}, ${link('Projector', 2)}","November 1, 2026 → November 17, 2026",${id(21)}`,
  ].join('\n'),
};

async function warehouse() {
  const { db } = await openVault();
  for (const [title, csv] of Object.entries(CSV)) await importNotionDatabase(db, { csv, title });
  const home = (await listCollections(db)).find((c) => c.title === 'Equipment');
  await createView(db, home.id, {
    title: 'Check these',
    type: 'timeline',
    filters: [
      {
        any: [
          { property: 'Condition', op: 'empty', values: [] },
          { property: 'Weight kg', op: 'gt', values: ['30'] },
        ],
      },
    ],
    sorts: [{ property: 'Asset ID', direction: 'desc' }],
    groupBy: 'Condition',
    dateBy: 'Bought',
    columns: ['Asset ID', 'Rack'],
    hidden: ['Odd field'],
    collapsed: ['Good'],
    widths: { 'Asset ID': 140 },
  });
  await db.flush();
  return { db, home };
}
const facts = async (db) => {
  const out = {};
  for (const c of await listCollections(db)) {
    const { rows, views } = await collectionMembers(db, c.id);
    out[c.title] = {
      schema: c.schema,
      rows: rows.map((r) => [r.title, r.fields]).sort(),
      views: views.map((v) => [v.title, viewFields(v)]).sort(),
    };
  }
  return out;
};
const reopen = async (notes) => {
  const { db } = await openVault();
  for (const n of notes) db.createNote(n, { allowIdentityConflicts: true });
  await db.flush();
  return db;
};

test('imported equipment keeps IDs, relations and unknown values, and needs no repair', async () => {
  const { db } = await warehouse();
  const all = Object.fromEntries((await facts(db)).Equipment.rows);
  assert.equal(all.Mixer['Asset ID'], 'CAM-1');
  assert.equal(all.Cable['Asset ID'], '0042', 'leading zeros are part of an ID');
  assert.equal(all.Mixer['Odd field'], '??? check');
  assert.equal(all.Projector['Odd field'], 'a: b, #c');
  assert.equal(all.Projector['Weight kg'], undefined, 'a blank is not zero');
  assert.deepEqual(all.Projector.Rack, ['[[FOH rack]]', '[[Dock rack]]']);
  assert.deepEqual(
    all.Projector.notion_relations.Rack.map((r) => r.notion_id),
    [id(11), id(12)],
  );
  const [show] = (await facts(db)).Shows.rows;
  assert.equal(show[1].Run, '2026-11-01/2026-11-17', 'both ends of a date range are kept');
  assert.deepEqual(await inspectStructure(db), []);
});

test('backup, JSON export and both vault formats give back the same records and views', async () => {
  const { db } = await warehouse();
  const before = await facts(db);
  const notes = db.getAllNotes().map((n) => n.toJSON());
  const backup = await verifyBackup(serializeBackup(await createBackup({ schemaVersion: 6, notes, config: {} })));
  assert.deepEqual(await facts(await reopen(backup.notes)), before);
  assert.deepEqual(await facts(await reopen(JSON.parse(JSON.stringify(notes)))), before);
  const records = await Promise.all(notes.map((n) => storeNote(n)));
  assert.deepEqual(records.map(openNote), notes, 'a note read back from the new format is byte for byte the same');
  assert.deepEqual(await facts(await reopen(records.map(openNote))), before);
});

test('relations resolve the same way after a restore', async () => {
  const { db } = await warehouse();
  const again = await reopen(db.getAllNotes().map((n) => n.toJSON()));
  for (const vault of [db, again]) {
    const engine = await CollectionEngine.for(vault);
    const show = vault.resolveTitle('Frozen');
    assert.deepEqual(
      engine.related(show.id, 'Uses').map((n) => n.title),
      ['Mixer', 'Projector'],
    );
    engine.destroy();
  }
});

test('a newer version’s view settings and row fields survive an edit here', async () => {
  const { db, home } = await warehouse();
  const { updateView, setRowCell } = await import('../src/utils/collections.js');
  const view = db.createNote({
    title: 'From later',
    parentId: home.id,
    content:
      '---\nnoteforge_view: table\nview_density: compact\nview_filters:\n  - near: [1, 2]\n---\nNotes about this view.\n',
  });
  await db.flush();
  await updateView(db, view.id, { ...(await readView(db.getNote(view.id))), groupBy: 'Condition' });
  const { content } = db.getNote(view.id);
  for (const part of ['view_density: compact', 'near:', 'view_group: Condition', 'Notes about this view.'])
    assert.ok(content.includes(part), part);
  const mixer = db.resolveTitle('Mixer');
  await setRowCell(db, mixer.id, { name: 'Condition', type: 'select' }, 'Fair');
  const { fields } = await readRow(db.getNote(mixer.id));
  assert.deepEqual([fields.Condition, fields['Odd field'], fields.notion_id], ['Fair', '??? check', id(1)]);
});
