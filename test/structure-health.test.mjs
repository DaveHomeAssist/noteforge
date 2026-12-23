// Q-010: Structure Health finds each kind of problem, fixes it in one step, and that step can be undone.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitTogether,
  createCollection,
  createRow,
  createView,
  readCollection,
  readRow,
} from '../src/utils/collections.js';
import { inspectStructure, planFixes } from '../src/utils/structure-health.js';
import { openVault } from './support/node-vault.mjs';

async function vault() {
  const { db, captured } = await openVault();
  const gear = await createCollection(db, {
    title: 'Equipment',
    schema: [
      { name: 'Asset ID', type: 'text' },
      { name: 'Status', type: 'select', options: ['Ready', 'Repair'] },
      { name: 'Channels', type: 'number' },
      { name: 'Bought', type: 'date' },
      { name: 'Rack', type: 'relation', target: '[[Racks]]' },
    ],
    defaults: { Status: 'Ready' },
  });
  await createCollection(db, { title: 'Racks', schema: [{ name: 'Units', type: 'number' }] });
  await createView(db, gear.id, { title: 'All gear', type: 'table' });
  await db.flush();
  return { db, captured, gear };
}
const run = async (db, filter = () => true) => {
  const issues = (await inspectStructure(db)).filter(filter);
  const next = await planFixes(db, issues);
  const undo = await commitTogether(db, next);
  return { issues, undo };
};
const kinds = (issues) => issues.map((i) => i.kind + ': ' + i.title).sort();

test('a tidy collection has no issues, and its views are not rows', async () => {
  const { db, gear } = await vault();
  await createRow(db, gear.id, { title: 'Mixer', fields: { 'Asset ID': 'A-1', Channels: 32 } });
  assert.deepEqual(await inspectStructure(db), []);
});

test('untyped rows get the properties of their collection', async () => {
  const { db, gear, captured } = await vault();
  const note = await db.createNote({ title: 'Loose', content: 'Just text\n', parentId: gear.id });
  await db.flush();
  const { issues, undo } = await run(db);
  assert.deepEqual(kinds(issues), ['untyped: Loose']);
  const row = await readRow(db.getNote(note.id));
  assert.equal(row.fields.Status, 'Ready');
  assert.ok(Object.hasOwn(row.fields, 'Channels'));
  assert.match(db.getNote(note.id).content, /Just text\n$/);
  assert.ok(captured.some((c) => c.note.id === note.id && c.note.content === 'Just text\n'));
  assert.deepEqual(await inspectStructure(db), []);
  await undo();
  assert.equal(db.getNote(note.id).content, 'Just text\n');
});

test('type mismatches convert only when nothing is lost', async () => {
  const { db, gear } = await vault();
  const row = await createRow(db, gear.id, {
    title: 'Mixer',
    fields: { Channels: '32', Bought: '2026/1/5', Status: 'On loan', Rack: 'Rack A' },
  });
  const odd = await createRow(db, gear.id, { title: 'Odd', fields: { Channels: 'about 12' } });
  await db.createNote({ title: 'Rack A' });
  await db.flush();
  const { issues } = await run(db);
  assert.equal(issues.filter((i) => i.kind === 'mismatch').length, 5);
  const { fields } = await readRow(db.getNote(row.id));
  assert.deepEqual([fields.Bought, fields.Status, fields.Rack], ['2026-01-05', 'On loan', ['[[Rack A]]']]);
  const { schema } = await readCollection(db.getNote(gear.id));
  assert.deepEqual(schema.find((c) => c.name === 'Status').options, ['Ready', 'Repair', 'On loan']);
  assert.equal(schema.find((c) => c.name === 'Channels').type, 'text');
  assert.equal((await readRow(db.getNote(odd.id))).fields.Channels, 'about 12');
  assert.deepEqual(await inspectStructure(db), []);
});

test('dangling links create the note once, or bring it back from Trash', async () => {
  const { db, gear } = await vault();
  await createRow(db, gear.id, { title: 'One', fields: { 'Asset ID': '1', Rack: ['[[Rack Z]]'] } });
  await createRow(db, gear.id, {
    title: 'Two',
    fields: { 'Asset ID': '2' },
    body: 'See [[Rack Z]] and `[[not a link]]`, [[Old]].',
  });
  const old = await db.createNote({ title: 'Old', content: 'kept' });
  await db.flush();
  db.trashNote ? db.trashNote(old.id) : db.deleteNote(old.id);
  await db.flush();
  const { issues, undo } = await run(db);
  assert.equal(issues.filter((i) => i.kind === 'dangling').length, 3);
  assert.equal(db.resolveTitle('Old').id, old.id);
  assert.equal(db.getAllNotes().filter((n) => n.title === 'Rack Z').length, 1);
  assert.deepEqual(await inspectStructure(db), []);
  await undo();
  assert.equal(db.resolveTitle('Rack Z'), null);
  assert.equal(db.resolveTitle('Old'), null);
});

test('duplicate IDs change only on the later note', async () => {
  const { db, gear } = await vault();
  const make = async (title, created, fields, body = '') => {
    const note = await createRow(db, gear.id, { title, fields, body });
    note.createdAt = created;
    return note;
  };
  const a = await make('First', '2026-01-01T00:00:00.000Z', { 'Asset ID': 'CAM-1', notion_id: 'x1' });
  const b = await make('Second', '2026-01-02T00:00:00.000Z', { 'Asset ID': 'cam-1', notion_id: 'x1' });
  const c = await make('Third', '2026-01-03T00:00:00.000Z', { 'Asset ID': 'CAM-1' }, 'One ^tag\n\nTwo ^tag\n');
  await db.flush();
  const { issues } = await run(db);
  assert.equal(issues.filter((i) => i.kind === 'duplicate').length, 4);
  const fields = async (n) => (await readRow(db.getNote(n.id))).fields;
  assert.equal((await fields(a))['Asset ID'], 'CAM-1');
  assert.equal((await fields(a)).notion_id, 'x1');
  assert.equal((await fields(b))['Asset ID'], 'cam-1-2');
  assert.equal((await fields(b)).notion_id, undefined);
  assert.equal((await fields(c))['Asset ID'], 'CAM-1-3');
  assert.match(db.getNote(c.id).content, /One \^tag\n\nTwo \^tag-2\n$/);
  assert.deepEqual(await inspectStructure(db), []);
});

test('an orphan moves to the top level and invalid YAML is reported without a fix', async () => {
  const { db } = await vault();
  const parent = await db.createNote({ title: 'Parent' });
  const child = await db.createNote({ title: 'Child', parentId: parent.id });
  const broken = await db.createNote({ title: 'Broken', content: '---\na: [1\n---\n' });
  await db.flush();
  db.notes.get(child.id).parentId = 'gone';
  const { issues } = await run(db);
  assert.deepEqual(kinds(issues), ['orphan: Child', 'unreadable: Broken']);
  assert.equal(issues.find((i) => i.kind === 'unreadable').fix, null);
  assert.equal(db.getNote(child.id).parentId, null);
  assert.equal(db.getNote(broken.id).content, '---\na: [1\n---\n');
});
