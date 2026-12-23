// Q-009: relations, rollups and formulas stay right by themselves, and only what changed is worked out again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CollectionEngine } from '../src/core/collection-engine.js';
import {
  CellError,
  collectionMembers,
  createCollection,
  createRow,
  createView,
  readCollection,
  readView,
  removeColumn,
  renameColumn,
  saveColumn,
  setRowCell,
} from '../src/utils/collections.js';
import { openVault } from './support/node-vault.mjs';

async function projects() {
  const { db, captured } = await openVault();
  const tasks = await createCollection(db, {
    title: 'Tasks',
    schema: [
      { name: 'Hours', type: 'number' },
      { name: 'Done', type: 'boolean' },
      { name: 'Project', type: 'relation', target: '[[Projects]]' },
      { name: 'Cost', type: 'formula', formula: 'Hours * 50' },
    ],
  });
  const home = await createCollection(db, {
    title: 'Projects',
    schema: [
      { name: 'Tasks', type: 'relation', target: '[[Tasks]]', inverse: 'Project' },
      { name: 'Total', type: 'rollup', rollup: { relation: 'Tasks', property: 'Cost', aggregation: 'sum' } },
      {
        name: 'Progress',
        type: 'rollup',
        rollup: { relation: 'Tasks', property: 'Done', aggregation: 'percent_checked' },
      },
      { name: 'Label', type: 'formula', formula: 'Title + ": " + Total' },
    ],
  });
  const stage = await createRow(db, home.id, { title: 'Stage' });
  const lights = await createRow(db, home.id, { title: 'Lights' });
  const rows = {};
  for (const [title, hours, project] of [
    ['Rig', 4, 'Stage'],
    ['Patch', 2, 'Stage'],
    ['Focus', 3, 'Lights'],
  ])
    rows[title] = await createRow(db, tasks.id, { title, fields: { Hours: hours, Project: ['[[' + project + ']]'] } });
  await db.flush();
  const engine = await CollectionEngine.for(db);
  return { db, captured, engine, tasks, home, stage, lights, rows };
}
const column = async (db, id, name) => (await readCollection(db.getNote(id))).schema.find((c) => c.name === name);

test('a rollup over a relation that points back updates when a row changes', async () => {
  const { db, engine, tasks, stage, lights, rows } = await projects();
  assert.deepEqual(engine.value(stage.id, 'Tasks'), ['[[Patch]]', '[[Rig]]']);
  assert.equal(engine.value(stage.id, 'Total'), 300);
  assert.equal(engine.value(stage.id, 'Label'), 'Stage: 300');
  assert.equal(engine.value(lights.id, 'Total'), 150);
  assert.equal(engine.value(stage.id, 'Progress'), 0);

  await setRowCell(db, rows.Rig.id, await column(db, tasks.id, 'Hours'), 10);
  await setRowCell(db, rows.Rig.id, await column(db, tasks.id, 'Done'), true);
  assert.equal(engine.value(stage.id, 'Total'), 600);
  assert.equal(engine.value(stage.id, 'Label'), 'Stage: 600');
  assert.equal(engine.value(stage.id, 'Progress'), 50);

  // Moving a task to another project changes both, with nothing pressed.
  await setRowCell(db, rows.Patch.id, await column(db, tasks.id, 'Project'), ['[[Lights]]']);
  assert.deepEqual(engine.value(stage.id, 'Tasks'), ['[[Rig]]']);
  assert.equal(engine.value(stage.id, 'Total'), 500);
  assert.equal(engine.value(lights.id, 'Total'), 250);

  // A new row, and one sent to Trash.
  await createRow(db, tasks.id, { title: 'Strike', fields: { Hours: 1, Project: ['[[Stage]]'] } });
  assert.equal(engine.value(stage.id, 'Total'), 550);
  db.trashNote ? db.trashNote(rows.Rig.id) : db.deleteNote(rows.Rig.id);
  assert.equal(engine.value(stage.id, 'Total'), 50);
});

test('a change works out only what depends on it', async () => {
  const { db, engine, tasks, home, stage, lights, rows } = await projects();
  const all = async () => {
    for (const id of [tasks.id, home.id])
      for (const row of (await collectionMembers(db, id, engine)).rows) JSON.stringify(row.fields);
  };
  await all();
  const first = engine.computed;
  await all();
  assert.equal(engine.computed, first, 'nothing changed, so nothing is worked out');
  await setRowCell(db, rows.Focus.id, await column(db, tasks.id, 'Hours'), 8);
  await all();
  // Focus: its own Cost. Lights: Tasks, Total, Progress, Label. Stage and its tasks: nothing.
  assert.equal(engine.computed - first, 5);
  assert.equal(engine.value(lights.id, 'Total'), 400);
  assert.equal(engine.value(stage.id, 'Total'), 300);
});

test('renaming a linked note keeps the relation', async () => {
  const { db, engine, stage, rows } = await projects();
  await setRowCell(db, stage.id, { name: 'Title', type: 'title' }, 'Main "A" stage');
  assert.deepEqual(engine.value(rows.Rig.id, 'Project'), ['[[Main "A" stage]]']);
  assert.equal(engine.value(stage.id, 'Total'), 300);
  assert.equal(engine.value(stage.id, 'Label'), 'Main "A" stage: 300');
});

test('an unknown stays unknown, and a broken or circular formula says so', async () => {
  const { db, engine, tasks, home, stage } = await projects();
  const bare = await createRow(db, tasks.id, { title: 'Bare', fields: { Project: ['[[Stage]]'] } });
  assert.equal(engine.value(bare.id, 'Cost'), null);
  assert.equal(engine.value(stage.id, 'Total'), 300);
  await saveColumn(db, home.id, { name: 'A', type: 'formula', formula: 'B + 1' });
  await saveColumn(db, home.id, { name: 'B', type: 'formula', formula: 'A + 1' });
  assert.ok(engine.value(stage.id, 'A') instanceof CellError);
  assert.match(engine.value(stage.id, 'A').message, /depends on itself/);
  await saveColumn(db, home.id, { name: 'B', type: 'formula', formula: '2' }, 'B');
  assert.equal(engine.value(stage.id, 'A'), 3);
});

test('a column without a full spec keeps showing the value Notion left', async () => {
  const { db, engine, home } = await projects();
  await saveColumn(db, home.id, { name: 'Old', type: 'formula', formula: 'notion:abc' });
  const row = await createRow(db, home.id, { title: 'Kept', fields: { Old: 42 } });
  assert.equal(engine.value(row.id, 'Old'), 42);
  assert.equal(engine.isLive(await column(db, home.id, 'Old'), await readCollection(db.getNote(home.id))), false);
});

test('renaming a property fixes rows, views, formulas and other collections in one undoable step', async () => {
  const { db, captured, engine, tasks, stage, rows } = await projects();
  const view = await createView(db, tasks.id, {
    title: 'Long',
    type: 'table',
    filters: [{ any: [{ property: 'Hours', op: 'gt', values: ['3'] }, { formula: 'Hours > 5' }] }],
    sorts: [{ property: 'Hours', direction: 'desc' }],
    hidden: ['Hours'],
    widths: { Hours: 90 },
  });
  await db.flush();
  const undo = await renameColumn(db, tasks.id, 'Hours', 'Crew hours');
  assert.equal(engine.value(stage.id, 'Total'), 300);
  assert.match(db.getNote(rows.Rig.id).content, /Crew hours: 4/);
  const saved = await readView(db.getNote(view.id));
  assert.equal(saved.filters[0].any[0].property, 'Crew hours');
  assert.equal(saved.filters[0].any[1].formula, 'prop("Crew hours") > 5');
  assert.deepEqual(
    [saved.sorts[0].property, saved.hidden, saved.widths],
    ['Crew hours', ['Crew hours'], { 'Crew hours': 90 }],
  );
  assert.ok(captured.some((c) => c.note.id === rows.Rig.id));
  await undo();
  assert.match(db.getNote(rows.Rig.id).content, /\nHours: 4/);
  assert.equal(engine.value(stage.id, 'Total'), 300);
});

test('removing a property leaves its values in the notes', async () => {
  const { db, tasks, rows } = await projects();
  await removeColumn(db, tasks.id, 'Hours');
  assert.equal(await column(db, tasks.id, 'Hours'), undefined);
  assert.match(db.getNote(rows.Rig.id).content, /Hours: 4/);
});

test('a title resolves to the note as it is now, not as it was when it was named', async () => {
  const { db, tasks, rows } = await projects();
  await setRowCell(db, rows.Rig.id, await column(db, tasks.id, 'Hours'), 99);
  assert.match(db.resolveTitle('Rig').content, /Hours: 99/);
});
