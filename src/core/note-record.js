// Block records (schema v7). A note's body is stored as typed blocks with
// permanent IDs; Markdown (NFM) is an exact projection of them. Contract and
// rationale: docs/architecture/record_model_v7.md.
//
// A block stores its meaning (`type`, `text`, `meta`). When the canonical
// serializer would not reproduce the author's bytes it also stores `raw`, and
// `gap` when the space before it is unusual. Editing a block means changing its
// meaning and deleting `raw`; every other block keeps its bytes. Frontmatter
// keeps its source bytes plus the typed reading of exactly those bytes
// (`props`), which src/core/property-records.js writes.

import { LIST_TYPES, numberedLabels, parse, renderBlockToMd } from '../utils/blocks.js';
import { splitFrontmatterSource } from '../utils/frontmatter-boundary.js';

export const RECORD_VERSION = 1;

/** @typedef {{key:string, type:string, value?:unknown}} PropertyRecord */
/** @typedef {{src:string, props?:PropertyRecord[], invalid?:string}} FrontRecord */
/** @typedef {{id:string, type:string, text:string, meta?:Record<string, any>, raw?:string, gap?:string}} BlockRecord */
/** @typedef {{v:number, front?:FrontRecord, eol?:string, blocks:BlockRecord[], tail?:string}} NoteRecord */

function randomId() {
  let id = '';
  while (id.length < 8) id = Math.random().toString(36).slice(2, 12);
  return id;
}

/** The space the canonical serializer puts before `block`. */
function defaultGap(previous, block) {
  if (!previous) return '';
  return LIST_TYPES.has(previous.type) && LIST_TYPES.has(block.type) && !block.meta?.blankBefore ? '\n' : '\n\n';
}

/** Body lines with their own terminators, split exactly where parse() splits. */
function sourceLines(body) {
  const lines = [];
  let start = 0;
  for (const match of body.matchAll(/\r\n?|\n/g)) {
    const end = match.index + match[0].length;
    lines.push({ start, textEnd: match.index, end, eol: match[0] });
    start = end;
  }
  lines.push({ start, textEnd: body.length, end: body.length, eol: '' });
  return lines;
}

/** What a block says, ignoring its anchor and the blank line before it. */
function meaning(block) {
  const { blockId, blankBefore, ...meta } = block.meta || {};
  return JSON.stringify([block.type, block.text, meta]);
}

/** 0..1: how much of two texts agrees at the start and the end. */
function likeness(left, right) {
  const longest = Math.max(left.length, right.length);
  if (!longest) return 1;
  const shortest = Math.min(left.length, right.length);
  let head = 0;
  while (head < shortest && left[head] === right[head]) head += 1;
  let foot = 0;
  while (foot < shortest - head && left[left.length - 1 - foot] === right[right.length - 1 - foot]) foot += 1;
  return (head + foot) / longest;
}

/** Match re-read blocks to the blocks they came from: the same anchor, then the
 * same meaning (so a moved block is recognised), then edits in place. */
function carryIds(blocks, previous) {
  const from = new Array(blocks.length).fill(-1);
  const free = new Set(previous.keys());
  const claim = (index, old) => {
    from[index] = old;
    free.delete(old);
  };
  const queue = (keyOf) => {
    const byKey = new Map();
    for (const old of free) {
      const key = keyOf(previous[old]);
      if (key === undefined) continue;
      if (byKey.has(key)) byKey.get(key).push(old);
      else byKey.set(key, [old]);
    }
    for (const olds of byKey.values()) olds.reverse();
    blocks.forEach((block, index) => {
      if (from[index] >= 0) return;
      const old = byKey.get(keyOf(block))?.pop();
      if (old !== undefined) claim(index, old);
    });
  };
  queue((block) => block.meta?.blockId);
  queue(meaning);
  for (let start = 0; start < blocks.length; start += 1) {
    if (from[start] >= 0) continue;
    let end = start;
    while (end < blocks.length && from[end] < 0) end += 1;
    const low = start ? from[start - 1] : -1;
    const high = end < blocks.length ? from[end] : previous.length;
    const olds = [...free].filter((old) => old > low && old < high);
    const run = Array.from({ length: end - start }, (_, offset) => start + offset);
    // Comparing every pair is only worth it for an ordinary edit, not a rewrite.
    if (olds.length === run.length || olds.length * run.length > 250_000) {
      for (const [offset, index] of run.slice(0, olds.length).entries()) claim(index, olds[offset]);
    } else {
      for (const old of olds) {
        let best = -1;
        let score = 0.3;
        for (const index of run) {
          if (from[index] >= 0) continue;
          const next = likeness(previous[old].text, blocks[index].text);
          if (next > score) {
            best = index;
            score = next;
          }
        }
        if (best >= 0) claim(best, old);
      }
    }
    start = end;
  }
  return from.map((old) => (old < 0 ? null : previous[old].id));
}

function assignIds(blocks, previous, newId) {
  const carried = previous?.length ? carryIds(blocks, previous) : [];
  const used = new Set(carried.filter(Boolean));
  const anchors = new Set(blocks.map((block) => block.meta?.blockId).filter(Boolean));
  return blocks.map((block, index) => {
    let id = carried[index];
    if (id) return id;
    id = block.meta?.blockId;
    if (!id || used.has(id)) {
      do id = newId();
      while (used.has(id) || anchors.has(id));
    }
    used.add(id);
    return id;
  });
}

/** Markdown -> record. `prev` is the note's current record: blocks keep their
 * IDs across the edit, and unchanged frontmatter keeps its typed properties.
 * Changed frontmatter comes back without `props`; type it before storing it.
 * @param {string} markdown
 * @param {{prev?: NoteRecord|null, newId?: () => string, inside?: boolean}} [options]
 * `inside` is for text from inside a block, where `---` is only a divider.
 * @returns {NoteRecord}
 */
export function parseRecord(markdown, { prev = null, newId = randomId, inside = false } = {}) {
  const split = splitFrontmatterSource(markdown);
  const body = inside ? markdown : split.body;
  /** @type {NoteRecord} */
  const record = { v: RECORD_VERSION, blocks: [] };
  if (split.hasFrontmatter && !inside) {
    const src = split.source.slice(0, split.bodyStart);
    record.front = prev?.front?.src === src ? structuredClone(prev.front) : { src };
  }
  const lines = sourceLines(body);
  const eol = lines[0].eol;
  const style =
    eol && eol !== '\n' && lines.every((line, i) => i === lines.length - 1 || line.eol === eol) ? eol : '\n';
  if (style !== '\n') record.eol = style;
  const styled = (text) => (style === '\n' ? text : text.replaceAll('\n', style));

  const spans = [];
  const parsed = parse(body, spans);
  // parse() always returns a block; a body with no text has none to record.
  if (!spans.length || !body.trim()) {
    if (body) record.tail = body;
    return record;
  }
  const numbers = numberedLabels(parsed);
  const ids = assignIds(parsed, prev?.blocks, newId);
  let offset = 0;
  parsed.forEach((block, index) => {
    const [first, after] = spans[index];
    const start = lines[first].start;
    const end = lines[after - 1].textEnd;
    const gap = body.slice(offset, start);
    const raw = body.slice(start, end);
    /** @type {BlockRecord} */
    const stored = { id: ids[index], type: block.type, text: block.text };
    if (Object.keys(block.meta || {}).length) stored.meta = block.meta;
    if (raw !== styled(renderBlockToMd(block, numbers))) stored.raw = raw;
    if (gap !== styled(defaultGap(parsed[index - 1], block))) stored.gap = gap;
    record.blocks.push(stored);
    offset = end;
  });
  if (offset < body.length) record.tail = body.slice(offset);
  return record;
}

/** The source of every block, and the space before it.
 * @param {NoteRecord} record */
export function projectParts({ blocks, eol = '\n' }) {
  const styled = (text) => (eol === '\n' ? text : text.replaceAll('\n', eol));
  const numbers = numberedLabels(blocks);
  return blocks.map((block, index) => ({
    gap: block.gap ?? styled(defaultGap(blocks[index - 1], block)),
    text: block.raw ?? styled(renderBlockToMd(block, numbers)),
  }));
}

/** Record -> Markdown, byte for byte what parseRecord() read.
 * @param {NoteRecord} record */
export function projectRecord(record) {
  const body = projectParts(record).map(({ gap, text }) => gap + text);
  return (record.front?.src ?? '') + body.join('') + (record.tail ?? '');
}

/** Find a block by the anchor written in the note, else by its permanent ID. */
export function resolveBlock(record, reference) {
  const id = String(reference ?? '').replace(/^\^/, '');
  const anchored = record.blocks.filter((block) => block.meta?.blockId === id);
  if (anchored.length > 1) return { status: 'duplicate', id, block: null };
  const block = anchored[0] ?? record.blocks.find((entry) => entry.id === id) ?? null;
  return { status: block ? 'resolved' : 'missing', id, block };
}

const spelled = ({ type, text, meta = {}, raw = null, gap = null }) =>
  JSON.stringify([type, text, Object.entries(meta).sort(([a], [b]) => (a < b ? -1 : 1)), raw, gap]);

/** Everything wrong with a stored record; an empty list means it is sound. */
export function checkRecord(record) {
  if (!record || !Array.isArray(record.blocks)) return ['The block record is missing.'];
  if (record.v !== RECORD_VERSION) return [`The block record version ${record.v} is not supported.`];
  const problems = [];
  const seen = new Set();
  for (const block of record.blocks) {
    if (typeof block?.id !== 'string' || !block.id) problems.push('A block has no ID.');
    else if (seen.has(block.id)) problems.push(`A duplicate block ID "${block.id}" is stored.`);
    seen.add(block?.id);
  }
  const again = parseRecord(projectRecord(record));
  if (again.blocks.length !== record.blocks.length)
    problems.push(`The note reads as ${again.blocks.length} blocks but stores ${record.blocks.length}.`);
  else
    record.blocks.forEach((block, index) => {
      if (spelled(block) !== spelled(again.blocks[index]))
        problems.push(`Block ${index + 1} does not match its source.`);
    });
  if ((again.front?.src ?? '') !== (record.front?.src ?? '')) problems.push('The frontmatter boundary moved.');
  return problems;
}
