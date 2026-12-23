// Manual page order: a number in a note's own frontmatter, so it travels with the note.
// Notes without one come after those that have one, A to Z. Contract: docs/spec/collections.md.
import { setFrontmatterProperty } from './frontmatter.js';
import { ORDER_KEY, isDescendant, manualOrder } from './tree.js';

/**
 * Orders to write so `ids` (siblings as they should appear) sort that way, with `moved`
 * just placed. Only notes that need a number get one, unless `seed` numbers them all.
 * @param {{id:string, content:string}[]} notes in the wanted order
 * @returns {Map<string, number>}
 */
export function planOrder(notes, moved, seed = false) {
  const at = notes.findIndex((n) => n.id === moved);
  const orders = notes.map(manualOrder);
  const out = new Map();
  if (!seed) {
    const before = orders.slice(0, at);
    const next = orders.slice(at + 1).find((o) => o != null) ?? null;
    if (before.every((o) => o != null)) {
      const prev = before.at(-1) ?? null;
      const value = next == null ? (prev ?? 0) + 1 : prev == null ? next - 1 : (prev + next) / 2;
      if (next == null || prev == null || (value - prev > 1e-6 && next - value > 1e-6)) return out.set(moved, value);
    } else if (next == null) {
      // Number everything above the note; what follows keeps its place by name.
      let last = 0;
      for (let i = 0; i <= at; i++) {
        const own = i === at ? null : orders[i];
        last = own != null && own > last ? own : last + 1;
        if (own !== last) out.set(notes[i].id, last);
      }
      return out;
    }
  }
  notes.forEach((n, i) => {
    if (orders[i] !== i + 1) out.set(n.id, i + 1);
  });
  return out;
}

/** Put a note under `parentId`, where `ids` has it. One transaction; the edit dates do not change. */
export async function placeNote(db, id, parentId, ids, seed) {
  db.onFlushDrafts?.();
  await db.flush();
  const note = db.getNote(id);
  if (!note || (parentId && !db.getNote(parentId))) throw new Error('That note is no longer there.');
  if (parentId === id || (parentId && isDescendant(db.getAllNotes(), id, parentId)))
    throw new Error('A note cannot go inside itself.');
  const token = db.captureMutationToken();
  const siblings = ids.map((x) => db.getNote(x)).filter(Boolean);
  const before = [];
  const next = [];
  for (const [noteId, order] of planOrder(siblings, id, seed)) {
    const now = db.getNote(noteId).toJSON();
    try {
      const content = await setFrontmatterProperty(now.content, ORDER_KEY, order);
      next.push({ ...now, content, ...(noteId === id ? { parentId } : {}) });
      before.push(now);
    } catch (error) {
      // A sibling with unreadable YAML keeps its place by name. The moved note itself must work.
      if (noteId === id) throw new Error('Fix the YAML at the top of ' + now.title + ' first.', { cause: error });
    }
  }
  if (!next.some((n) => n.id === id) && note.parentId !== parentId) {
    before.push(note.toJSON());
    next.push({ ...note.toJSON(), parentId });
  }
  if (!next.length) return false;
  // An order is not an edit of the text, so it makes no revision.
  await db.commitPlannedNotes(next, before, 'reorder', token, async () => true);
  return true;
}
