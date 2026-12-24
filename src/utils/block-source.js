// The editor's side of the source-preserving rule: a block nobody changed is written
// back with the author's own bytes, and only an edited block is spelled by
// serialize(). Reading and spelling are the record model's (src/core/note-record.js),
// so what the editor saves and what storage keeps cannot drift apart.

import { parseRecord, projectRecord } from '../core/note-record.js';
import { makeBlock } from './blocks.js';

const metaKey = (meta) => JSON.stringify(meta ?? {});

/** Markdown -> editor blocks. `origin` remembers each block as it was read. */
export function openBlocks(markdown) {
  const { blocks, eol, tail } = parseRecord(markdown);
  let before = null;
  const open = blocks.map(({ type, text, meta = {}, raw, gap }) => {
    const block = makeBlock(type, text, meta);
    if (raw !== undefined || gap !== undefined)
      block.origin = { type, text, meta: metaKey(meta), raw, gap, before: before?.id, beforeType: before?.type };
    before = block;
    return block;
  });
  if (!open.length) return { blocks: [makeBlock('paragraph', '')], eol, tail: '' };
  return { blocks: open, eol, tail };
}

/** A fence the author never closed can only stay open at the end of the note. */
const swallows = (block, raw) => block.type === 'code' && !/\n```[^\n]*$/.test(raw.replace(/\r/g, ''));

/** Editor blocks -> Markdown.
 * @param {any[]} blocks
 * @param {{eol?:string, tail?:string}} [source] */
export function closeBlocks(blocks, { eol, tail } = {}) {
  return projectRecord({
    v: 1,
    eol,
    tail,
    blocks: blocks.map((block, index) => {
      const { id, type, text, meta, origin } = block;
      const out = { id, type, text, meta };
      if (!origin || origin.type !== type) return out;
      const before = blocks[index - 1];
      if (origin.gap !== undefined && origin.before === before?.id && origin.beforeType === before?.type)
        out.gap = origin.gap;
      if (origin.raw === undefined || origin.text !== text || origin.meta !== metaKey(meta)) return out;
      if (index === blocks.length - 1 || !swallows(block, origin.raw)) out.raw = origin.raw;
      return out;
    }),
  });
}
