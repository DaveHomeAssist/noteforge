// Q-011: manual sibling order lives in each note and survives a round trip.
import assert from 'node:assert/strict';
import test from 'node:test';
import { placeNote, planOrder } from '../src/utils/note-order.js';
import { manualOrder } from '../src/utils/tree.js';
import { openVault } from './support/node-vault.mjs';

const list = (...orders) =>
  orders.map((o, i) => ({ id: 'abcdefgh'[i], content: o == null ? 'x' : '---\nnoteforge_order: ' + o + '\n---\n' }));
const plan = (notes, moved, seed) => Object.fromEntries(planOrder(notes, moved, seed));

test('only the notes that need a number get one', () => {
  assert.deepEqual(plan(list(1, 9, 2), 'b'), { b: 1.5 });
  assert.deepEqual(plan(list(9, 1, 2), 'a'), { a: 0 });
  assert.deepEqual(plan(list(1, 2, null), 'c'), { c: 3 });
  assert.deepEqual(plan(list(null, null, null), 'b'), { a: 1, b: 2 });
  assert.deepEqual(plan(list(null, null, null), 'b', true), { a: 1, b: 2, c: 3 });
  // Halving runs out of room, so the whole group is numbered again.
  assert.deepEqual(plan(list(1, null, 1.0000001), 'b'), { b: 2, c: 3 });
});

test('the order is read only from the frontmatter', () => {
  assert.equal(manualOrder({ content: '---\nnoteforge_order: -2.5\n---\n' }), -2.5);
  assert.equal(manualOrder({ content: '---\na: 1\n---\nnoteforge_order: 4\n' }), null);
  assert.equal(manualOrder({ content: 'noteforge_order: 4' }), null);
});

test('placing a note writes one transaction, keeps edit dates and refuses a loop', async () => {
  const { db, captured } = await openVault();
  const make = (title, parentId = null) => db.createNote({ title, content: title + ' text\n', parentId });
  const [a, b, c] = ['A', 'B', 'C'].map((t) => make(t));
  await db.flush();
  const dates = [a, b, c].map((n) => db.getNote(n.id).updatedAt);
  captured.length = 0;
  await placeNote(db, c.id, null, [c.id, a.id, b.id], true);
  assert.deepEqual(
    [c, a, b].map((n) => manualOrder(db.getNote(n.id))),
    [1, 2, 3],
  );
  assert.match(db.getNote(c.id).content, /C text\n$/);
  assert.deepEqual(
    [a, b, c].map((n) => db.getNote(n.id).updatedAt),
    dates,
  );
  assert.equal(captured.length, 0);
  // Into another note, between nothing.
  await placeNote(db, a.id, b.id, [a.id], false);
  assert.equal(db.getNote(a.id).parentId, b.id);
  await assert.rejects(placeNote(db, b.id, a.id, [b.id], false), /inside itself/);
});
