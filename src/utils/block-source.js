// The editor's side of the source-preserving rule: a block nobody changed is written
// back with the author's own bytes, and only an edited block is spelled by
// serialize(). Reading and spelling are the record model's (src/core/note-record.js),
// so what the editor saves and what storage keeps cannot drift apart.

import { parseRecord, projectParts, projectRecord } from '../core/note-record.js';
import { foldBlocks, listNumbers, mayFold } from './block-nest.js';
import { makeBlock, numberedLabels, renderBlockToMd } from './blocks.js';

const metaKey = (meta) => JSON.stringify(meta ?? {});

/** Markdown -> editor blocks. `origin` remembers each block as it was read.
 * @param {string} markdown
 * @param {{inside?:boolean}} [options] `inside`: the text comes from inside a block */
export function openBlocks(markdown, options) {
  const record = parseRecord(markdown, options);
  const { eol, tail } = record;
  const styled = (text) => (eol ? text.replaceAll('\n', eol) : text);
  const read = mayFold(markdown)
    ? foldBlocks(record.blocks, projectParts(record), (joined, first, source) => ({
        ...joined,
        gap: record.blocks[first].gap,
        ...(styled(joined.text) !== source && { raw: source }),
      }))
    : record.blocks;
  let before = null;
  const open = read.map(({ type, text, meta = {}, raw, gap }) => {
    const block = makeBlock(type, text, meta);
    if (raw !== undefined || gap !== undefined)
      block.origin = { type, text, meta: metaKey(meta), raw, gap, before: before?.id, beforeType: before?.type };
    before = block;
    return block;
  });
  if (!open.length) return { blocks: [makeBlock('paragraph', '')], eol, tail: '' };
  if (read !== record.blocks) keepNumbers(open);
  return { blocks: open, eol, tail };
}

/** An item the author numbered from 1 again keeps its number until it is edited. */
function keepNumbers(blocks) {
  const plain = numberedLabels(blocks);
  const numbers = listNumbers(blocks);
  blocks.forEach((block, index) => {
    if (block.type !== 'numbered' || block.origin?.raw || numbers.get(block.id) === plain.get(block.id)) return;
    const before = blocks[index - 1];
    const { type, text, meta } = block;
    block.origin ??= { type, text, meta: metaKey(meta), before: before?.id, beforeType: before?.type };
    block.origin.raw = renderBlockToMd(block, plain);
  });
}

/** A fence the author never closed can only stay open at the end of the note. */
const swallows = (block, raw) => block.type === 'code' && !/\n```[^\n]*$/.test(raw.replace(/\r/g, ''));

/** Editor blocks -> Markdown.
 * @param {any[]} blocks
 * @param {{eol?:string, tail?:string}} [source] */
export function closeBlocks(blocks, { eol, tail } = {}) {
  const plain = numberedLabels(blocks);
  const numbers = listNumbers(blocks);
  return projectRecord({
    v: 1,
    eol,
    tail,
    blocks: blocks.map((block, index) => {
      const { id, type, text, meta, origin } = block;
      /** @type {import('../core/note-record.js').BlockRecord} */
      const out = { id, type, text, meta };
      // blocks.js starts a list again after what stands under an item; the list goes on.
      if (numbers.get(id) !== plain.get(id))
        out.raw =
          (eol ?? '\n') === '\n'
            ? renderBlockToMd(block, numbers)
            : renderBlockToMd(block, numbers).replaceAll('\n', eol);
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
