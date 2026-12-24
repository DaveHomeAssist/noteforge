// Selecting text over several blocks. Each block is its own editable element, and a
// browser keeps a selection inside one of those. So while a selection spans blocks
// the whole canvas becomes one editable surface, the browser draws and extends the
// selection, and every change is applied to the block model here instead of the DOM.

import { serialize, LIST_TYPES, makeBlock } from '../utils/blocks.js';
import { inlineTokens, sourceOffset } from '../utils/inline.js';
import { offsetIn, openMarks, showLive, textPosition } from '../utils/live-text.js';

const pointAt = (x, y) => {
  if (document.caretPositionFromPoint) {
    const spot = document.caretPositionFromPoint(x, y);
    return spot && { node: spot.offsetNode, offset: spot.offset };
  }
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
};
const order = (a, b) => a.index - b.index || a.offset - b.offset;

export class BlockRange {
  constructor(editor) {
    this.editor = editor;
    this.active = false;
    this.press = null; // where a mouse press that may become a selection started
    const host = editor.host;
    host.addEventListener('mousedown', (event) => this.#onPress(event), true);
    host.addEventListener('beforeinput', (event) => this.#onBeforeInput(event));
    host.addEventListener('compositionstart', () => this.active && this.replace(''), true);
    this.onMove = (event) => this.#onMove(event);
    this.onRelease = () => this.#onRelease();
  }

  destroy() {
    this.#stopTracking();
  }

  // === where the selection is ==============================================

  /** A DOM position as { block, index, offset }, or null outside the blocks. */
  #place(node, offset) {
    const editor = this.editor;
    const at = node?.nodeType === 1 ? (node.childNodes[offset] ?? node) : node;
    const element = at?.nodeType === 1 ? at : at?.parentElement;
    const row = editor.ownRow(element);
    if (!row) return null;
    const index = editor.indexOfBlock(row.dataset.id);
    const block = editor.blocks[index];
    if (!block) return null;
    const content = editor.contentOf(block.id);
    if (!content.contains(node)) return { block, index, offset: 0 };
    if (!editor.hasPlainText(block)) return { block, index, offset: 0 };
    const seen = offsetIn(content, node, offset);
    const exact = content.dataset.raw === 'true' || block.type === 'code';
    return { block, index, offset: exact ? seen : sourceOffset(inlineTokens(block.text), block.text, seen) };
  }

  /** Both ends in document order, or null when nothing spans blocks. */
  ends() {
    if (!this.active) return null;
    const selection = window.getSelection();
    if (!selection.rangeCount) return null;
    const anchor = this.#place(selection.anchorNode, selection.anchorOffset) ?? this.anchor;
    const focus = this.#place(selection.focusNode, selection.focusOffset) ?? this.focus;
    if (!anchor || !focus) return null;
    this.anchor = anchor;
    this.focus = focus;
    const [start, end] = [anchor, focus].sort(order);
    return { start, end };
  }

  /** The part of each block that is selected. Blocks without text count whole. */
  segments() {
    const ends = this.ends();
    if (!ends) return [];
    const { start, end } = ends;
    return this.editor.blocks.slice(start.index, end.index + 1).map((block, i, all) => {
      const text = this.editor.hasPlainText(block);
      return {
        block,
        text,
        from: text && i === 0 ? start.offset : 0,
        to: text ? (i === all.length - 1 ? end.offset : block.text.length) : 0,
      };
    });
  }

  // === starting and ending ==================================================

  /** Span from the current caret or selection to a place in another block. */
  begin(anchor, focus) {
    const { editor } = this;
    editor.syncFocused();
    this.active = true;
    editor.focusedId = null;
    editor.host.contentEditable = 'true';
    editor.host.classList.add('is-ranging');
    editor.host.focus({ preventScroll: true });
    this.select(anchor, focus);
  }

  /** Select between two { id, offset } places. */
  select(anchor, focus) {
    const [from, to] = [anchor, focus].map(({ id, offset }) => {
      const block = this.editor.blockById(id);
      const content = this.editor.contentOf(id);
      if (!this.editor.hasPlainText(block)) return { node: content, offset: 0 };
      if (block.type !== 'code' && content.dataset.raw !== 'true') {
        content.dataset.raw = 'true';
        showLive(content, block.text);
        openMarks(content, -1);
      }
      return textPosition(content, offset);
    });
    window.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  }

  /** Back to one editable element per block. */
  end() {
    if (!this.active) return;
    const { editor } = this;
    this.active = false;
    editor.host.removeAttribute('contenteditable');
    editor.host.classList.remove('is-ranging');
    for (const content of editor.host.querySelectorAll('.blk[data-raw="true"]')) {
      const block = editor.blockById(content.closest('.blk-row')?.dataset.id);
      if (block && block.type !== 'code') editor.fillContent(content, block, false);
    }
    editor.selectionMoved?.();
  }

  // === mouse ================================================================

  #onPress(event) {
    if (this.active) this.end();
    this.#stopTracking();
    const content = event.target.closest?.('.blk[contenteditable="true"]');
    const row = content?.closest('.blk-row');
    if (event.button || event.shiftKey || !row || row.parentElement !== this.editor.host) return;
    this.press = { id: row.dataset.id, row };
    document.addEventListener('mousemove', this.onMove);
    document.addEventListener('mouseup', this.onRelease);
  }

  #onMove(event) {
    if (!(event.buttons & 1)) return this.#onRelease();
    const { editor, press } = this;
    if (!this.active) {
      const over = document.elementFromPoint(event.clientX, event.clientY);
      const row = editor.ownRow(over);
      if (!row) {
        // WebKit would go on with its own text selection.
        if (this.#beyond(over)) event.preventDefault();
        return;
      }
      if (row.dataset.id === press.id) return;
      const content = editor.contentOf(press.id);
      const selection = window.getSelection();
      if (!content?.contains(selection.anchorNode)) return;
      const anchor = { id: press.id, offset: offsetIn(content, selection.anchorNode, selection.anchorOffset) };
      this.begin(anchor, anchor);
    }
    const spot = pointAt(event.clientX, event.clientY);
    if (!spot || !this.#place(spot.node, spot.offset)) return;
    event.preventDefault();
    const { anchorNode, anchorOffset } = window.getSelection();
    window.getSelection().setBaseAndExtent(anchorNode, anchorOffset, spot.node, spot.offset);
  }

  /** The drag left the block that holds this editor: whole blocks around it are meant. */
  #beyond(over) {
    let { editor } = this;
    while (editor.parent && !editor.host.contains(over)) {
      const { id } = editor.parentBlock;
      editor = editor.parent;
      const row = editor.ownRow(over);
      if (!row) continue;
      // WebKit gives the focus back to a block that still holds the text selection.
      window.getSelection().removeAllRanges();
      editor.selectSpan(id, row.dataset.id);
      return true;
    }
    return false;
  }

  #onRelease() {
    this.#stopTracking();
    if (!this.active) return this.editor.selectionMoved?.();
    const ends = this.ends();
    if (ends && ends.start.block === ends.end.block)
      this.#collapseInto(this.anchor.block, this.anchor.offset, this.focus.offset);
    else this.editor.selectionMoved?.();
  }

  #stopTracking() {
    this.press = null;
    document.removeEventListener('mousemove', this.onMove);
    document.removeEventListener('mouseup', this.onRelease);
  }

  /** The selection fits one block again: hand it back to that block. */
  #collapseInto(block, from, to = from) {
    this.end();
    this.editor.focusBlock(block.id, to);
    if (from !== to && this.editor.hasPlainText(block)) this.editor.selectIn(block.id, from, to);
  }

  // === keyboard =============================================================

  /** Keys while a selection spans blocks. Returns whether the key was handled. */
  keydown(event) {
    const { editor } = this;
    const key = event.key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    const ends = this.ends();
    if (!ends) {
      this.end();
      return false;
    }
    if (event.key.startsWith('Arrow') && !(event.altKey && event.shiftKey)) {
      event.preventDefault();
      if (event.shiftKey) this.#extend(event.key, mod);
      else {
        const side = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? ends.start : ends.end;
        this.#collapseInto(side.block, side.offset);
      }
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.#collapseInto(this.focus.block, this.focus.offset);
      return true;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      editor.indentBlocks(
        this.segments().map(({ block }) => block),
        event.shiftKey ? -1 : 1,
      );
      return true;
    }
    if (mod && key === 'a') {
      event.preventDefault();
      this.end();
      editor.selectAllBlocks();
      return true;
    }
    if ((mod && (key === 'd' || key === '/')) || (event.altKey && event.shiftKey && event.key.startsWith('Arrow'))) {
      // Whole-block commands work on every block the selection touches.
      const ids = this.segments().map(({ block }) => block.id);
      this.end();
      editor.selectBlocks(ids);
      return editor.blockCommand(event);
    }
    return false;
  }

  /** Shift+arrow: let the browser move the end, and step over what it cannot enter. */
  #extend(arrow, far) {
    const { editor } = this;
    const forward = arrow === 'ArrowRight' || arrow === 'ArrowDown';
    const line = arrow === 'ArrowUp' || arrow === 'ArrowDown';
    const selection = window.getSelection();
    const before = this.focus;
    if (line && far) {
      const block = editor.blocks[forward ? editor.blocks.length - 1 : 0];
      this.select(this.#id(this.anchor), { id: block.id, offset: forward ? block.text.length : 0 });
      return;
    }
    selection.modify?.('extend', forward ? 'forward' : 'backward', line ? 'line' : far ? 'word' : 'character');
    const place = this.#place(selection.focusNode, selection.focusOffset);
    const moved = place && (forward ? order(place, before) > 0 : order(place, before) < 0);
    if (!moved || Math.abs(place.index - before.index) > 1) {
      const block = editor.blocks[before.index + (forward ? 1 : -1)];
      const edge = { id: before.block.id, offset: forward ? before.block.text.length : 0 };
      this.select(
        this.#id(this.anchor),
        block ? { id: block.id, offset: forward === line ? block.text.length : forward ? 0 : block.text.length } : edge,
      );
    }
    const ends = this.ends();
    if (ends && ends.start.block === ends.end.block)
      this.#collapseInto(this.anchor.block, this.anchor.offset, this.focus.offset);
    else editor.selectionMoved?.();
  }

  #id = ({ block, offset }) => ({ id: block.id, offset });

  #onBeforeInput(event) {
    if (!this.active) return;
    event.preventDefault();
    const { inputType } = event;
    if (inputType.startsWith('delete')) this.replace('');
    else if (inputType === 'insertText' || inputType === 'insertReplacementText')
      this.replace(event.data ?? event.dataTransfer?.getData('text/plain') ?? '');
    else if (inputType === 'insertLineBreak') this.replace('\n');
    else if (inputType === 'insertParagraph') this.split();
  }

  // === changes ==============================================================

  /** Remove what is selected and join the two ends. Returns where the caret goes. */
  #cut() {
    const { editor } = this;
    const parts = this.segments();
    const first = parts[0];
    const last = parts.at(-1);
    this.end();
    const head = first.text ? first.block.text.slice(0, first.from) : '';
    const tail = last.text ? last.block.text.slice(last.to) : '';
    const at = editor.indexOfBlock(first.block.id);
    let target = first.text ? first.block : last.text ? last.block : null;
    if (!target || (target.type === 'code' && first.block !== last.block && !first.from))
      target = makeBlock('paragraph', '');
    target.text = head + tail;
    editor.blocks.splice(at, parts.length, target);
    return { block: target, offset: head.length };
  }

  #finish({ block, offset }) {
    this.editor.dropFocusAndRender();
    this.editor.focusBlock(block.id, offset);
    this.editor.snapshot();
  }

  /** Type over the selection. */
  replace(text) {
    const caret = this.#cut();
    caret.block.text = caret.block.text.slice(0, caret.offset) + text + caret.block.text.slice(caret.offset);
    this.#finish({ block: caret.block, offset: caret.offset + text.length });
  }

  /** Enter over the selection: what stays before it and after it are two blocks. */
  split() {
    const { block, offset } = this.#cut();
    const type = LIST_TYPES.has(block.type) ? block.type : 'paragraph';
    const next = makeBlock(
      type,
      block.text.slice(offset),
      type === 'paragraph' ? {} : { indent: block.meta?.indent || 0 },
    );
    block.text = block.text.slice(0, offset);
    this.editor.blocks.splice(this.editor.indexOfBlock(block.id) + 1, 0, next);
    this.#finish({ block: next, offset: 0 });
  }

  /** The selection as Markdown. A block that is only partly selected at its start is plain text. */
  markdown() {
    return serialize(
      this.segments()
        .filter((part) => !part.text || part.to > part.from || part.block.text === '')
        .map(({ block, text, from, to }) => {
          const { blockId, ...meta } = block.meta ?? {};
          if (!text) return { ...block, meta };
          return from
            ? makeBlock('paragraph', block.text.slice(from, to))
            : { ...block, meta, text: block.text.slice(0, to) };
        }),
    );
  }

  /** Change the selected text of every block with `change(text, from, to)`. */
  edit(change) {
    const { editor } = this;
    this.ends();
    const [anchor, focus] = [this.#id(this.anchor), this.#id(this.focus)];
    const backwards = order(this.anchor, this.focus) > 0;
    const parts = this.segments().filter((part) => part.text && part.block.type !== 'code' && part.to > part.from);
    for (const { block, from, to } of parts) {
      const next = change(block.text, from, to);
      block.text = next.text;
      const [start, end] = backwards ? [focus, anchor] : [anchor, focus];
      if (start.id === block.id) start.offset = next.start;
      if (end.id === block.id) end.offset = next.end;
      const content = editor.contentOf(block.id);
      delete content.dataset.raw;
      editor.fillContent(content, block, false);
    }
    this.select(anchor, focus);
    editor.snapshot();
  }
}
