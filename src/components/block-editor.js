// Notion-style block editor. Owns the `.editor__blocks` canvas: one
// contenteditable row per block. The block being edited shows its Markdown with
// the formatting applied and the markers tucked away (src/utils/live-text.js), so
// its text is still exactly the source; other blocks render through the
// renderMarkdown pipeline (so wikilinks stay clickable & XSS-safe).
//
// Markdown is never the in-memory model — blocks are — but openBlocks()/
// closeBlocks() keep note.content a markdown string, and write every block nobody
// changed back byte for byte. Design: docs/architecture/editor_core.md.

import { parse, serialize, makeBlock, LIST_TYPES } from '../utils/blocks.js';
import { listNumbers, makeCallout, makeColumns, makeToggle, makeUnder, nestOf, ownerOf } from '../utils/block-nest.js';
import { readComments, splitComments, writeComments } from '../utils/block-comments.js';
import { closeBlocks, openBlocks } from '../utils/block-source.js';
import { inlineTokens, sourceOffset } from '../utils/inline.js';
import { offsetIn, openMarks, showLive, textPosition } from '../utils/live-text.js';
import { renderInline, renderMarkdown, setKnownTitles } from '../utils/markdown.js';
import { escapeHtml, uid } from '../utils/helpers.js';
import { fileToBannerDataURL } from '../utils/image.js';
import { nextHeadingAnchor } from '../utils/headings.js';
import { splitFrontmatterSource } from '../utils/frontmatter-boundary.js';
import { icon } from '../ui/icons.js';
import { moveMenuFocus } from '../ui/menu-nav.js';
import { BlockRange } from './block-range.js';
import { fillNest } from './block-nest-view.js';

const MULTILINE = new Set(['code', 'raw']); // edited as plain multi-line text
const NONTEXT = new Set(['divider', 'date', 'image']); // not text-editable: select & delete
// Image src allowlist — same policy as banners: web + image data URLs only, so a
// crafted note can't turn an <img src> into a tracking beacon or odd scheme.
const SAFE_IMG = /^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);)/i;
const MAX_INDENT = 6;
const UNDO_LIMIT = 100;
const MAC = /Mac|iP(?:hone|ad|od)/.test(navigator.platform);
// Ctrl/⌘ + key (or Ctrl/⌘ + Shift + key) -> format command.
/** The platform's own command key. On a Mac, Ctrl+letter belongs to the text system. */
export const command = (e) => (MAC ? e.metaKey : e.ctrlKey);
// The format commands load when a block is first edited; a key pressed before that waits.
let formats = null;
export const loadFormats = () =>
  import('../utils/inline-format.js').then((module) => {
    formats = module;
  });
const FORMAT_KEYS = { b: 'strong', i: 'em', u: 'u', e: 'code' };
const FORMAT_SHIFT_KEYS = { s: 'del', x: 'del', h: 'mark' };
const FORMAT_INPUTS = { formatBold: 'strong', formatItalic: 'em', formatUnderline: 'u', formatStrikeThrough: 'del' };
let dragging = null; // { editor, blocks }
const OPENED = new Map(); // note + toggle title -> open, for as long as the app is open
const PASTED_URL = /^(?:https?:\/\/|mailto:)\S+$/i;

// The slash menu lists items in this order, under these group labels.
const SLASH_GROUPS = [
  { id: 'text', label: 'Text' },
  { id: 'lists', label: 'Lists' },
  { id: 'insert', label: 'Insert' },
];

const SLASH_ITEMS = [
  {
    key: 'paragraph',
    group: 'text',
    icon: 'pilcrow',
    label: 'Text',
    hint: 'Plain paragraph',
    apply: { type: 'paragraph' },
  },
  {
    key: 'h1',
    group: 'text',
    icon: 'heading-1',
    label: 'Heading 1',
    hint: 'Big section heading',
    apply: { type: 'heading', meta: { level: 1 } },
  },
  {
    key: 'h2',
    group: 'text',
    icon: 'heading-2',
    label: 'Heading 2',
    hint: 'Medium heading',
    apply: { type: 'heading', meta: { level: 2 } },
  },
  {
    key: 'h3',
    group: 'text',
    icon: 'heading-3',
    label: 'Heading 3',
    hint: 'Small heading',
    apply: { type: 'heading', meta: { level: 3 } },
  },
  { key: 'quote', group: 'text', icon: 'text-quote', label: 'Quote', hint: 'Quoted passage', apply: { type: 'quote' } },
  {
    key: 'callout',
    group: 'text',
    icon: 'message-square-warning',
    label: 'Callout',
    hint: 'Highlighted note box',
    apply: { wrap: 'callout' },
  },
  {
    key: 'code',
    group: 'text',
    icon: 'code',
    label: 'Code',
    hint: 'Code block',
    apply: { type: 'code', meta: { lang: '' } },
  },
  {
    key: 'bullet',
    group: 'lists',
    icon: 'list',
    label: 'Bulleted list',
    hint: 'Simple bullet list',
    apply: { type: 'bullet' },
  },
  {
    key: 'numbered',
    group: 'lists',
    icon: 'list-ordered',
    label: 'Numbered list',
    hint: 'Ordered list',
    apply: { type: 'numbered' },
  },
  {
    key: 'todo',
    group: 'lists',
    icon: 'square-check-big',
    label: 'To-do',
    hint: 'Checkbox task',
    apply: { type: 'todo', meta: { checked: false } },
  },
  {
    key: 'toggle',
    group: 'lists',
    icon: 'list-collapse',
    label: 'Toggle',
    hint: 'Collapsible section',
    apply: { wrap: 'toggle' },
  },
  { key: 'table', group: 'insert', icon: 'table', label: 'Table', hint: 'Editable table', apply: { type: 'table' } },
  {
    key: 'divider',
    group: 'insert',
    icon: 'minus',
    label: 'Divider',
    hint: 'Horizontal rule',
    apply: { type: 'divider' },
  },
  {
    key: 'date',
    group: 'insert',
    icon: 'calendar',
    label: 'Date',
    hint: "Insert today's date",
    apply: { type: 'date' },
  },
  {
    key: 'collection database',
    group: 'insert',
    icon: 'folder-kanban',
    label: 'Collection',
    hint: 'Table, board or calendar of notes',
    apply: { type: 'collection' },
  },
  {
    key: 'chart',
    group: 'insert',
    icon: 'chart-column',
    label: 'Chart',
    hint: 'Bars or a line from a collection',
    apply: { type: 'code', meta: { lang: 'nf-chart' }, text: '' },
  },
  {
    key: 'columns 2',
    group: 'insert',
    icon: 'columns-2',
    label: '2 columns',
    hint: 'Blocks side by side',
    apply: { wrap: 'columns', count: 2 },
  },
  {
    key: 'columns 3',
    group: 'insert',
    icon: 'columns-3',
    label: '3 columns',
    hint: 'Blocks side by side',
    apply: { wrap: 'columns', count: 3 },
  },
  {
    key: 'math formula latex',
    group: 'insert',
    icon: 'sigma',
    label: 'Math',
    hint: 'A formula in LaTeX',
    apply: { type: 'code', meta: { lang: 'math' }, text: '' },
  },
  {
    key: 'bookmark',
    group: 'insert',
    icon: 'bookmark',
    label: 'Bookmark',
    hint: 'A web address as a card',
    apply: { type: 'bookmark' },
  },
  { key: 'image', group: 'insert', icon: 'image', label: 'Image', hint: 'Upload a picture', apply: { type: 'image' } },
];

/** Polite announcement through the app's status region, when the host page has one. */
function announce(message) {
  const status = document.getElementById('app-status');
  if (status) status.textContent = message;
}

const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

const todayISO = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function blockHeading(block) {
  if (block.type === 'heading') return { level: block.meta?.level || 1, text: block.text };
  if (block.type !== 'raw') return null;
  const match = /^(#{4,6})\s+(.+?)\s*$/.exec(block.text || '');
  return match ? { level: match[1].length, text: match[2] } : null;
}

/**
 * Format an ISO date (YYYY-MM-DD) as a friendly label, parsed as local time.
 * Rejects calendar-invalid values (e.g. 2026-02-30) that JS would silently roll
 * over to a different day — showing the raw value instead of a misleading label.
 */
const formatDateLabel = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  const d = m && new Date(`${iso}T00:00:00`);
  if (
    !m ||
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== +m[1] ||
    d.getMonth() + 1 !== +m[2] ||
    d.getDate() !== +m[3]
  ) {
    return iso || 'No date';
  }
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
};

export class BlockEditor {
  /**
   * @param {HTMLElement} host  the `.editor__blocks` container
   * @param {{ initialMarkdown?:string, onChange?:()=>void,
   *           onOpenWikilink?:(t:string)=>void, getTitles?:()=>string[],
   *           resolveNote?:(t:string)=>object|null, noteId?:string, noteTitle?:string,
   *           onStatus?:(message:string)=>void }} opts
   */
  constructor(host, opts = {}) {
    this.host = host;
    this.host.tabIndex = -1; // focusable so multi-select keyboard ops reach #onKeydown
    this.onChange = opts.onChange || (() => {});
    this.onOpenWikilink = opts.onOpenWikilink || (() => {});
    this.getTitles = opts.getTitles || (() => []);
    this.resolveNote = opts.resolveNote || (() => null);
    this.noteId = opts.noteId || null;
    this.noteTitle = opts.noteTitle || 'Untitled';
    this.onStatus = opts.onStatus || (() => {});
    this.enhancer = opts.enhancer || null;
    // An editor inside a block of another editor: a callout, a toggle, a column.
    this.opts = opts;
    this.parent = opts.parent || null;
    this.parentBlock = opts.parentBlock || null;
    this.nests = new Map(); // block id -> { nest, kids }, for the blocks that hold others
    this.busy = 0; // open popovers and synced blocks being edited
    this.titleId = null; // the toggle whose title has the caret

    this.#loadSource(opts.initialMarkdown || '');
    this.focusedId = null;
    this.selectedId = null; // for non-editable blocks (divider/date/image)
    this.selectedIds = new Set(); // multi-block selection (shift-click range)
    this._selectAnchor = null;
    this.isComposing = false;
    this.datePickerOpen = false; // native date <input> is open
    this.imageBusy = false; // an image file is being picked / downscaled
    this.destroyed = false; // set on teardown; late async work becomes a no-op
    this.rendering = false;
    this.tableEditing = false; // a table cell holds focus (keep isEditing() true)
    this.lastSnapshotAt = 0;

    this.undoStack = [];
    this.redoStack = [];
    this.baseline = this.#clone(this.blocks); // state before the pending edit
    // Preserve undo/redo history when the editor is rebuilt for the SAME note
    // (e.g. a metadata change triggers a re-render) so an unrelated edit doesn't
    // wipe the user's in-editor history.
    if (opts.history) {
      if (Array.isArray(opts.history.undoStack)) this.undoStack = opts.history.undoStack;
      if (Array.isArray(opts.history.redoStack)) this.redoStack = opts.history.redoStack;
    }

    this.range = new BlockRange(this);
    this.menu = null; // { kind:'slash'|'link', el, items, index, blockId, from, to }

    this.#render();
    this.#bind();
  }

  // === public API (used by editor.js) =====================================

  serialize() {
    this.syncFocused();
    return this.markdown();
  }

  /** The Markdown of the blocks as they are now. */
  markdown() {
    if (!this.sourceDirty) return this.originalMarkdown;
    const body = closeBlocks(this.blocks, this.source);
    return this.frontmatter ? `${this.frontmatter.raw}${this.frontmatter.separator}${body}` : body;
  }

  /** True while an edit/selection is in flight — editor.js must not re-render then. */
  isEditing() {
    return (
      !!this.focusedId ||
      !!this.selectedId ||
      this.selectedIds.size > 0 ||
      this.range.active ||
      this.isComposing ||
      !!this.menu ||
      this.datePickerOpen ||
      this.imageBusy ||
      this.tableEditing ||
      !!this.titleId ||
      !!this.busy ||
      this.#kids().some((kid) => kid.isEditing())
    );
  }

  /** Snapshot the undo/redo stacks so a same-note re-render can carry history over. */
  exportHistory() {
    return { undoStack: this.undoStack, redoStack: this.redoStack };
  }

  setMarkdown(md) {
    this.#closeBlockActions();
    this.#loadSource(md || '');
    this.baseline = this.#clone(this.blocks);
    this.undoStack = [];
    this.redoStack = [];
    this.#render();
  }

  setEnhancer(enhancer) {
    this.enhancer = enhancer || null;
    this.#render();
  }

  setFrontmatterRaw(raw) {
    if (!this.frontmatter) return false;
    this.frontmatter.raw = String(raw ?? '');
    this.sourceDirty = true;
    this.onChange();
    return true;
  }

  assignBlockId(block) {
    if (!block || !this.blocks.includes(block)) return null;
    this.syncFocused();
    if (!block.meta?.blockId) {
      const used = new Set(this.blocks.map((entry) => entry.meta?.blockId).filter(Boolean));
      let id = uid();
      while (used.has(id)) id = uid();
      block.meta = { ...block.meta, blockId: id };
      this.snapshot();
      this.#render();
    }
    return block.meta.blockId;
  }

  /** Comments on blocks of this note: { block, at, text }. */
  get comments() {
    return readComments(this.source.tail);
  }

  set comments(list) {
    this.source.tail = this.tail + writeComments(list);
    this.sourceDirty = true;
    this.onChange();
  }

  /** Take blocks out, as one change that can be undone. */
  removeBlocks(blocks) {
    this.#clearMultiSelectState();
    this.#remove(blocks);
    this.dropFocusAndRender();
  }

  /** The whole note as Markdown, after a change to one of its blocks from elsewhere. */
  replaceSource(markdown) {
    return typeof markdown === 'string' && (this.applyMarkdown(markdown) || true);
  }

  /** Draw the blocks that show other notes' blocks again. */
  redrawEmbeds() {
    for (const block of this.blocks)
      if (/!\[\[/.test(block.text) && block.id !== this.focusedId) this.#rerenderRowShell(block);
  }

  /** Draw the comment marks again, without taking the caret away. */
  redrawComments() {
    const { focusedId } = this;
    if (!focusedId) return this.#render();
    const offset = this.#caretOffset(this.contentOf(focusedId));
    this.dropFocusAndRender();
    this.focusBlock(focusedId, offset);
  }

  /** Whether a node belongs to a menu or bar this editor has open. */
  isBusyWith(node) {
    return Boolean(node && [this.menu?.el, this.toolbar?.el, this.blockActions?.el].some((box) => box?.contains(node)));
  }

  /** Change one block from outside the editable text: a chart's settings, a link to a new collection. */
  setBlock(block, patch, index = null) {
    const here = this.blocks.includes(block);
    if (!here && index === null) return;
    this.syncFocused();
    this.sourceDirty = true;
    if (here) {
      Object.assign(block, patch);
      this.#rerenderRowShell(block);
    } else {
      // The note was read again while a dialog was open, which drops a block still empty.
      const same = block.text && this.blocks[index]?.text === block.text;
      this.blocks.splice(index, same ? 1 : 0, makeBlock('paragraph', patch.text));
      this.dropFocusAndRender();
    }
    this.snapshot();
    this.onChange();
  }

  #loadSource(markdown) {
    const source = String(markdown ?? '');
    const split = this.parent ? { hasFrontmatter: false } : splitFrontmatterSource(source);
    this.originalMarkdown = source;
    this.sourceDirty = false;
    this.frontmatter = split.hasFrontmatter ? { raw: split.raw, separator: split.separator } : null;
    this.#open(source);
  }

  #open(markdown) {
    const { body, comments } = this.parent ? { body: markdown, comments: '' } : splitComments(markdown);
    const { blocks, eol, tail } = openBlocks(body, { inside: Boolean(this.parent) });
    this.blocks = blocks;
    this.tail = tail ?? '';
    this.source = { eol, tail: this.tail + comments };
  }

  focusFirst() {
    const first = this.blocks.find((b) => !NONTEXT.has(b.type));
    if (first) this.focusBlock(first.id, 'start');
  }

  focusTask(occurrence) {
    const at = Number(occurrence);
    const find = (editor, seen) => {
      let count = seen;
      for (const block of editor.blocks) {
        if (block.type === 'todo') {
          if (count === at) return { editor, block };
          count += 1;
        }
        // The task list counts what stands in toggles and columns, not what is quoted.
        if (block.type === 'quote') continue;
        editor.#openToggle(block, () => /\[[ x]\]/i.test(block.text));
        for (const kid of editor.nests.get(block.id)?.kids ?? []) {
          const found = find(kid, count);
          if (typeof found === 'object') return found;
          count = found;
        }
      }
      return count;
    };
    const found = find(this, 0);
    if (typeof found !== 'object') return false;
    found.editor.focusBlock(found.block.id, 'start');
    found.editor.rowOf(found.block.id)?.scrollIntoView({ block: 'center' });
    return true;
  }

  /** Plain editable text per block for modeless find navigation. */
  findEntries(query = '') {
    this.syncFocused();
    const word = query.toLowerCase();
    return this.blocks.flatMap((block) => {
      this.#openToggle(block, () => word && block.text.toLowerCase().includes(word));
      const kids = this.nests.get(block.id)?.kids;
      return kids ? kids.flatMap((kid) => kid.findEntries(query)) : [{ id: block.id, text: block.text }];
    });
  }

  /** Focus one raw block and select an exact UTF-16 text range. */
  selectTextRange(blockId, start, end) {
    const block = this.blockById(blockId);
    if (!block) return this.#kids().some((kid) => kid.selectTextRange(blockId, start, end));
    if (NONTEXT.has(block.type) || block.type === 'table') return false;
    this.focusBlock(blockId, start);
    const content = this.contentOf(blockId);
    if (!content) return false;
    const length = content.textContent.length;
    const from = Math.max(0, Math.min(Number(start) || 0, length));
    this.selectIn(blockId, from, Math.max(from, Math.min(Number(end) || from, length)));
    content.scrollIntoView({ block: 'center' });
    return true;
  }

  /** Replace the complete Markdown model as one undoable editor action. */
  applyMarkdown(markdown) {
    this.syncFocused();
    const previous = this.#clone(this.blocks);
    const current = this.serialize();
    const source = String(markdown ?? '');
    if (current === source) return false;
    const split = splitFrontmatterSource(source);
    this.undoStack.push(previous);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.#open(source);
    this.frontmatter = split.hasFrontmatter ? { raw: split.raw, separator: split.separator } : null;
    this.sourceDirty = true;
    this.baseline = this.#clone(this.blocks);
    this.focusedId = null;
    this.selectedId = null;
    this.#clearMultiSelectState();
    this.#render();
    this.onChange();
    return true;
  }

  jumpToHeading(anchor, { focus = true } = {}) {
    const row = [...this.host.querySelectorAll('[data-heading-anchor]')].find(
      (element) => element.dataset.headingAnchor === anchor,
    );
    if (!row) return false;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    if (focus) {
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    }
    return true;
  }

  jumpToBlock(blockId, { focus = true } = {}) {
    const id = String(blockId ?? '').replace(/^\^/, '');
    const matches = [...this.host.querySelectorAll('[data-block-id]')].filter(
      (element) => element.dataset.blockId === id,
    );
    if (matches.length !== 1) return false;
    const row = matches[0];
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
    if (focus) {
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    }
    return true;
  }

  destroy() {
    this.destroyed = true; // any in-flight image insert resolving later becomes a no-op
    this.imageBusy = false;
    this.#cleanupImagePicker();
    this.#closeMenu();
    this.#closeBlockActions();
    this.#dropNests();
    this.range.destroy();
    this.toolbar?.destroy();
    document.removeEventListener('selectionchange', this.__onSelection);
    window.removeEventListener('resize', this.__onWinChange, true);
    window.removeEventListener('scroll', this.__onWinChange, true);
  }

  #cleanupImagePicker() {
    if (this.__imgOnFocus) {
      window.removeEventListener('focus', this.__imgOnFocus);
      this.__imgOnFocus = null;
    }
    if (this.__imgInput) {
      this.__imgInput.remove();
      this.__imgInput = null;
    }
  }

  // === rendering ==========================================================

  #render() {
    // Clearing the host detaches the focused block, which fires a synchronous
    // focusout on stale DOM. Suppress commits during that window (the model is
    // already authoritative) via the `rendering` guard in #onFocusOut. The
    // try/finally ensures a render exception can't wedge the flag true forever
    // (which would silently suppress all future blur-commits).
    this.rendering = true;
    try {
      this.#dropNests();
      this.#settle();
      setKnownTitles(this.getTitles());
      const numbers = listNumbers(this.blocks);
      const headingCounts = new Map();
      this.headingAnchors = new Map();
      for (const block of this.blocks) {
        const heading = blockHeading(block);
        if (heading)
          this.headingAnchors.set(block.id, {
            ...heading,
            anchor: nextHeadingAnchor(heading.text, headingCounts),
          });
      }
      this.host.innerHTML = '';
      this.enhancer?.prepend?.(this.host, this);
      for (const block of this.blocks) {
        this.host.appendChild(this.#buildRow(block, numbers));
      }
      this.enhancer?.append?.(this.host, this);
    } finally {
      this.rendering = false;
    }
  }

  #buildRow(block, numbers) {
    const row = el('div', 'blk-row');
    row.dataset.id = block.id;
    row.dataset.type = block.type;
    if (block.meta?.blockId) row.dataset.blockId = block.meta.blockId;
    const heading = this.headingAnchors?.get(block.id);
    if (heading) {
      row.dataset.level = heading.level;
      if (!this.parent) {
        row.dataset.headingAnchor = heading.anchor;
        row.id = heading.anchor;
      }
      row.setAttribute('role', 'heading');
      row.setAttribute('aria-level', String(heading.level));
    }
    row.style.setProperty('--indent', block.meta?.indent || 0);
    if (block.id === this.selectedId || this.selectedIds.has(block.id)) row.classList.add('blk-row--selected');

    const gutter = el('div', 'blk-gutter');
    gutter.contentEditable = 'false';
    gutter.innerHTML =
      `<button type="button" class="blk-add" title="Insert block below" aria-label="Insert block below" tabindex="-1">${icon('plus')}</button>` +
      `<button type="button" class="blk-handle" title="Turn into, or drag to reorder" aria-label="Turn into, or drag to reorder" draggable="true" tabindex="-1">${icon('grip-vertical')}</button>`;
    row.appendChild(gutter);

    const marker = this.#buildMarker(block, numbers);
    if (marker) row.appendChild(marker);

    const nest = nestOf(block);
    if (nest) row.dataset.nest = nest.kind;
    const content = el('div', 'blk markdown');
    content.dataset.type = block.type;
    // Tables and blocks that hold blocks are a non-editable shell around editable parts.
    content.contentEditable = NONTEXT.has(block.type) || block.type === 'table' || nest ? 'false' : 'true';
    this.fillContent(content, block, /*raw*/ false);
    row.appendChild(content);
    this.enhancer?.decorateRow?.(row, block, this);
    return row;
  }

  #renderOptions() {
    // An embed from this same note shows what is typed now, not what was saved last.
    const { root } = this;
    return {
      resolveNote: (title) => {
        const note = this.resolveNote(title);
        return note && note.id === this.noteId ? Object.create(note, { content: { value: root.markdown() } }) : note;
      },
      sourceNoteId: this.noteId,
      maxDepth: 5,
    };
  }

  #buildMarker(block, numbers) {
    if (block.type === 'bullet') {
      const m = el('span', 'blk-marker blk-marker--bullet');
      m.contentEditable = 'false';
      m.textContent = '•';
      return m;
    }
    if (block.type === 'numbered') {
      const m = el('span', 'blk-marker blk-marker--num');
      m.contentEditable = 'false';
      m.textContent = (numbers.get(block.id) || 1) + '.';
      return m;
    }
    if (block.type === 'todo') {
      const m = el('span', 'blk-marker blk-marker--todo');
      m.contentEditable = 'false';
      // A real <button> so it's focusable + keyboard-operable (Space/Enter activate it
      // natively) and has an accessible name — the prior <span> was mouse-only.
      m.innerHTML = `<button type="button" class="blk-check ${block.meta?.checked ? 'is-checked' : ''}" role="checkbox" aria-checked="${!!block.meta?.checked}" aria-label="Toggle to-do"></button>`;
      return m;
    }
    return null;
  }

  /** Fill a content element with either raw text or rendered HTML. */
  fillContent(content, block, raw) {
    content.className = 'blk markdown'; // reset per-render marker classes (callout/broken)
    if (nestOf(block)) {
      this.#fillNest(content, block);
      return;
    }
    if (block.type === 'divider') {
      content.innerHTML = '<hr>';
      return;
    }
    if (block.type === 'image') {
      this.#fillImage(content, block);
      return;
    }
    if (block.type === 'table') {
      this.#fillTable(content, block);
      return;
    }
    if (block.type === 'date') {
      const iso = block.meta?.date || '';
      content.innerHTML =
        `<button class="blk-date" type="button" tabindex="-1" title="Change date">` +
        `${icon('calendar')} ${escapeHtml(formatDateLabel(iso))}</button>`;
      return;
    }
    if (MULTILINE.has(block.type)) {
      if (raw || block.type === 'code') {
        content.textContent = block.text; // code always shows source
        content.dataset.raw = 'true';
      } else {
        // blurred raw block: render (tables/HTML display properly)
        setKnownTitles(this.getTitles());
        content.innerHTML = renderMarkdown(block.text, this.#renderOptions());
        delete content.dataset.raw;
      }
      return;
    }
    if (raw) {
      content.dataset.raw = 'true';
      showLive(content, block.text);
    } else {
      delete content.dataset.raw;
      setKnownTitles(this.getTitles());
      content.innerHTML = block.text ? renderInline(block.text, this.#renderOptions()) : '';
    }
  }

  #fillImage(content, block) {
    const src = block.meta?.src || '';
    content.innerHTML = '';
    if (src && SAFE_IMG.test(src)) {
      const fig = el('figure', 'blk-figure');
      const img = el('img', 'blk-img');
      img.src = src; // set as a property, only after the allowlist check
      img.alt = block.meta?.alt || '';
      img.loading = 'lazy';
      img.addEventListener('error', () => content.classList.add('blk-img--broken'));
      fig.appendChild(img);
      if (block.meta?.alt) {
        const cap = el('figcaption', 'blk-figcaption');
        cap.textContent = block.meta.alt;
        fig.appendChild(cap);
      }
      content.appendChild(fig);
    } else {
      // no/unsafe src — show the raw markdown; never load it as an <img>
      content.textContent = `![${block.meta?.alt || ''}](${src})`;
    }
  }

  // === blocks that hold blocks ============================================
  // Each inside is an editor of its own on the Markdown inside. It reports every
  // change up, so the note stays one text with one undo history.

  #kids() {
    return [...this.nests.values()].flatMap(({ kids }) => kids);
  }

  get root() {
    return this.parent ? this.parent.root : this;
  }

  #dropNests(id) {
    for (const [key, { kids }] of this.nests)
      if (id === undefined || key === id) {
        for (const kid of kids) kid.destroy();
        this.nests.delete(key);
      }
  }

  isNest(block) {
    return this.nests.has(block.id) || Boolean(nestOf(block));
  }

  #fillNest(content, block) {
    this.#dropNests(block.id);
    const nest = nestOf(block);
    const open = (host, part) =>
      new BlockEditor(host, {
        ...this.opts,
        enhancer: this.enhancer,
        initialMarkdown: nest.parts[part],
        history: null,
        onChange: null,
        parent: this,
        parentBlock: block,
      });
    const entry = { nest, kids: [] };
    this.nests.set(block.id, entry);
    content.classList.add('blk--nest');
    entry.kids = fillNest(this, block, content, nest, open);
  }

  /** What is open or closed is how a toggle is looked at, not part of the note. */
  isOpen(block) {
    const { open, title } = nestOf(block);
    return OPENED.get(`${this.noteId}\n${title}`) ?? open;
  }

  setOpen(block, open) {
    OPENED.set(`${this.noteId}\n${nestOf(block).title}`, open);
    this.#rerenderRowShell(block);
  }

  #openToggle(block, when) {
    if (nestOf(block)?.kind === 'toggle' && !this.isOpen(block) && when()) this.setOpen(block, true);
  }

  /** Write what is inside a block back into the block. */
  #gather(block, change) {
    const { nest, kids } = this.nests.get(block.id);
    block.text = nest.build(kids.length ? kids.map((kid) => kid.markdown()) : nest.parts, change);
  }

  /** A block inside `kid` changed. */
  nestChanged(kid, coalesce) {
    this.#gather(kid.parentBlock);
    this.snapshot(coalesce);
  }

  /** Another callout type or toggle title. */
  changeNest(block, change, coalesce = false) {
    const wasOpen = change.title !== undefined && this.isOpen(block);
    const entry = this.nests.get(block.id);
    this.#gather(block, change);
    entry.nest = nestOf(block);
    if (wasOpen) OPENED.set(`${this.noteId}\n${entry.nest.title}`, true);
    this.snapshot(coalesce);
    if (!change.callout) return;
    this.#rerenderRowShell(block);
    this.focusBlock(block.id, 'end');
  }

  /** What stands under a list item needs that item above it, at the same level. */
  #settle() {
    const numbers = listNumbers(this.blocks);
    for (let i = 0; i < this.blocks.length; i += 1) {
      const block = this.blocks[i];
      if (block.meta?.under === undefined) continue;
      const owner = ownerOf(this.blocks, i);
      const [inner] = nestOf(block).parts;
      if (!owner || !inner.trim())
        this.blocks.splice(i, 1, ...(inner.trim() ? openBlocks(inner, { inside: true }).blocks : []));
      else if (block.meta.of !== (owner.meta?.indent || 0))
        Object.assign(block, makeUnder(owner, inner, numbers.get(owner.id)));
    }
  }

  /** The caret at the start or the end of everything in this editor. */
  focusEdge(edge) {
    this.focusBlock((edge === 'start' ? this.blocks[0] : this.blocks.at(-1)).id, edge);
  }

  /** The caret leaves `kid` upwards or downwards. */
  leave(kid, step) {
    const block = kid.parentBlock;
    const { kids } = this.nests.get(block.id);
    const next = kids[kids.indexOf(kid) + step];
    if (next) next.focusEdge(step < 0 ? 'end' : 'start');
    else if (step < 0 && this.#titleOf(block)) this.focusTitle(block, 'end');
    else this.focusBeside(block, step);
  }

  /** The caret goes to the block before or after `block`, wherever that is. */
  focusBeside(block, step) {
    const next = this.blocks[this.indexOfBlock(block.id) + step];
    if (next) this.focusBlock(next.id, step < 0 ? 'end' : 'start');
    else if (this.parent) this.parent.leave(this, step);
    else if (step > 0) this.addAfter(block);
  }

  /** A new block to type in, after `block`. */
  addAfter(block, fresh = makeBlock('paragraph', '')) {
    this.blocks.splice(this.indexOfBlock(block.id) + 1, 0, fresh);
    this.dropFocusAndRender();
    this.focusBlock(fresh.id, 'start');
    this.snapshot();
  }

  #titleOf(block) {
    return this.contentOf(block.id)?.querySelector(':scope > .blk-toggle > .blk-toggle__title');
  }

  focusTitle(block, edge) {
    const title = this.#titleOf(block);
    title.focus();
    const sel = window.getSelection();
    sel.selectAllChildren(title);
    if (edge === 'end') sel.collapseToEnd();
    else sel.collapseToStart();
  }

  /** Take a block apart: what it held stands in its place. */
  unwrap(block, focus = null) {
    const { nest, kids } = this.nests.get(block.id);
    const empty = kids.findIndex((kid) => kid.blocks.length === 1 && kid.blocks[0] === focus && !focus.text);
    if (nest.kind === 'columns' && kids.length > 2 && empty >= 0) {
      block.text = makeColumns(nest.parts.map((_, i) => kids[i].markdown()).toSpliced(empty, 1));
      this.dropFocusAndRender();
      this.nests.get(block.id).kids[Math.max(0, empty - 1)].focusEdge('end');
      this.snapshot();
      return;
    }
    const inside = kids.length
      ? kids.flatMap((kid) => kid.blocks)
      : nest.parts.flatMap((part) => openBlocks(part, { inside: true }).blocks);
    if (nest.title) inside.unshift(makeBlock('paragraph', nest.title));
    this.blocks.splice(this.indexOfBlock(block.id), 1, ...inside);
    this.dropFocusAndRender();
    this.focusBlock((focus ?? inside[0]).id, 'start');
    this.snapshot();
  }

  /** Put neighbouring blocks into a new callout, toggle or columns block. */
  #wrap(blocks, { wrap, count }) {
    const list = this.withFamily(blocks);
    const at = this.indexOfBlock(list[0].id);
    const [first] = list;
    const spell = (some) => closeBlocks(some.map((block) => ({ ...block, origin: undefined })));
    const inner = spell(list);
    const text = this.hasPlainText(first) && first.type !== 'code';
    const one = text && list.length === 1;
    const parts = Array.from({ length: count ?? 0 }, (_, i) =>
      list.length === count ? spell([list[i]]) : i ? '' : inner,
    );
    const block =
      wrap === 'callout'
        ? makeBlock('quote', makeCallout(one ? first.text : inner))
        : makeBlock(
            'raw',
            wrap === 'columns'
              ? makeColumns(parts)
              : makeToggle(text ? first.text : '', text ? spell(list.slice(1)) : inner),
          );
    this.blocks.splice(at, list.length, block);
    if (at === this.blocks.length - 1 && !this.parent) this.blocks.push(makeBlock('paragraph', ''));
    if (wrap === 'toggle') OPENED.set(`${this.noteId}\n${nestOf(block).title}`, true);
    this.dropFocusAndRender();
    if (wrap === 'toggle') this.focusTitle(block, 'end');
    else this.nests.get(block.id).kids[0].focusEdge('end');
    this.snapshot();
  }

  /** Move blocks into the block above them, when that one can hold blocks. */
  nestUnder(blocks) {
    const list = this.withFamily(blocks);
    const above = this.blocks[this.indexOfBlock(list[0].id) - 1];
    if (!above) return false;
    const kind = nestOf(above)?.kind;
    const holds = kind ? kind !== 'columns' : above.type === 'quote' || LIST_TYPES.has(above.type);
    if (!holds) return false;
    this.syncFocused();
    const nested = closeBlocks(list.map((block) => ({ ...block })));
    this.blocks = this.blocks.filter((block) => !list.includes(block));
    let into = above;
    if (kind) {
      const nest = nestOf(above);
      above.text = nest.build([[nest.parts[0], nested].filter(Boolean).join('\n\n')]);
      if (kind === 'toggle') OPENED.set(`${this.noteId}\n${nest.title}`, true);
    } else if (above.type === 'quote') above.text = `${above.text}\n\n${nested}`;
    else {
      const { type, text, meta } = makeUnder(above, nested, listNumbers(this.blocks).get(above.id));
      into = makeBlock(type, text, meta);
      this.blocks.splice(this.indexOfBlock(above.id) + 1, 0, into);
    }
    this.dropFocusAndRender();
    const kid = this.nests.get(into.id)?.kids[0];
    kid?.focusBlock(kid.blocks[Math.max(0, kid.blocks.length - list.length)].id, 'end');
    this.snapshot();
    return true;
  }

  /** Move a block, and what follows it, out of `kid` to stand after the block that held them. */
  takeOut(kid, block) {
    const holder = kid.parentBlock;
    const at = kid.indexOfBlock(block.id);
    const out = kid.blocks.slice(at); // what follows comes along, so the order stays
    this.root.together(() => {
      kid.#remove(out);
      this.blocks.splice(this.indexOfBlock(holder.id) + 1, 0, ...out);
      this.dropFocusAndRender(); // drops what stood under a list item when it is empty
      this.focusBlock(block.id, 'end');
      this.snapshot();
    });
  }

  /** Several changes as one undo step. */
  together(change) {
    this.holding = true;
    try {
      change();
    } finally {
      this.holding = false;
    }
    this.snapshot();
  }

  /** The row of this editor that a node is in, past any rows inside it. */
  ownRow(node) {
    let row = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.blk-row');
    while (row && row.parentElement !== this.host) row = row.parentElement.closest('.blk-row');
    return row ?? null;
  }

  /** Whether an event is this editor's own, not one of an editor inside it. */
  owns(node) {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    return element?.closest?.('.editor__blocks, .blk-nest') === this.host;
  }

  /** What stands right under a list item, if anything does. */
  #under(block) {
    const next = this.blocks[this.indexOfBlock(block.id) + 1];
    return next?.meta?.of !== undefined && next.meta.of === (block.meta?.indent || 0) ? next : null;
  }

  /** Another level for a list item. What stands under it comes along. */
  #setIndent(block, indent) {
    const under = LIST_TYPES.has(block.type) && this.#under(block);
    block.meta = { ...block.meta, indent };
    if (under) Object.assign(under, makeUnder(block, nestOf(under).parts[0], listNumbers(this.blocks).get(block.id)));
  }

  /** Blocks with all that belongs to them: deeper list items and what stands under an item. */
  withFamily(blocks) {
    const all = new Set(blocks);
    for (const block of blocks) {
      if (!LIST_TYPES.has(block.type)) continue;
      const level = block.meta?.indent || 0;
      for (const next of this.blocks.slice(this.indexOfBlock(block.id) + 1)) {
        const mine =
          next.meta?.under === undefined
            ? LIST_TYPES.has(next.type) && (next.meta?.indent || 0) > level
            : next.meta.of >= level;
        if (!mine) break;
        all.add(next);
      }
    }
    return this.blocks.filter((block) => all.has(block));
  }

  // === tables (editable grid) =============================================

  /** Render an editable table grid into the (non-editable) block shell. */
  #fillTable(content, block) {
    const meta = block.meta || {};
    const rows =
      Array.isArray(meta.rows) && meta.rows.length
        ? meta.rows
        : [
            ['', ''],
            ['', ''],
          ];
    const align = Array.isArray(meta.align) ? meta.align : [];

    const wrap = el('div', 'blk-table-wrap');
    wrap.contentEditable = 'false';
    const table = el('table', 'blk-table');
    rows.forEach((row, r) => {
      const tr = el('tr');
      row.forEach((cell, c) => {
        const td = el(r === 0 ? 'th' : 'td');
        td.contentEditable = 'true';
        td.dataset.r = String(r);
        td.dataset.c = String(c);
        td.textContent = cell;
        if (align[c]) td.style.textAlign = align[c];
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
    wrap.appendChild(table);

    const tools = el('div', 'blk-table-tools');
    tools.contentEditable = 'false';
    tools.innerHTML =
      '<button type="button" data-tbl="addcol" tabindex="-1" title="Add column">＋ Col</button>' +
      '<button type="button" data-tbl="addrow" tabindex="-1" title="Add row">＋ Row</button>' +
      '<button type="button" data-tbl="delcol" tabindex="-1" title="Remove last column">－ Col</button>' +
      '<button type="button" data-tbl="delrow" tabindex="-1" title="Remove last row">－ Row</button>';
    wrap.appendChild(tools);

    // Clearing the old grid blurs the focused cell, firing a focusout that would
    // otherwise commit the *stale* DOM back over meta.rows. Suppress commits during
    // the swap with the same `rendering` guard #render uses (save/restore so this
    // nests safely when called from within #render).
    const prevRendering = this.rendering;
    this.rendering = true;
    try {
      content.innerHTML = '';
      content.appendChild(wrap);
    } finally {
      this.rendering = prevRendering;
    }

    table.addEventListener('input', () => this.#commitTable(block, content));
    table.addEventListener('keydown', (e) => this.#tableKeydown(e, block, content));
    table.addEventListener('focusin', () => {
      this.tableEditing = true;
      if (this.selectedId) {
        // editing a cell cancels a pending block-level selection
        this.selectedId = null;
        content.closest('.blk-row')?.classList.remove('blk-row--selected');
      }
    });
    table.addEventListener('focusout', (e) => {
      if (this.rendering) {
        this.tableEditing = false;
        return;
      } // a re-render detached us
      if (content.contains(e.relatedTarget)) return; // moving between cells — stay in edit mode
      this.tableEditing = false;
      this.#commitTable(block, content);
    });
    table.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
      document.execCommand('insertText', false, text.replace(/\r?\n/g, ' ')); // plain-text, single line
    });
    tools.addEventListener('mousedown', (e) => e.preventDefault()); // don't steal caret from the cell
    tools.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tbl]');
      if (btn) this.#tableMutate(btn.dataset.tbl, block, content);
    });
  }

  /** Read every cell from the DOM back into block.meta.rows. */
  #commitTable(block, content) {
    const table = content.querySelector('table.blk-table');
    if (!table) return;
    const rows = [...table.querySelectorAll('tr')].map((tr) =>
      [...tr.children].map((td) => td.textContent.replace(/\r?\n/g, ' ')),
    );
    if (!rows.length) return;
    block.meta = { ...block.meta, rows, align: (block.meta?.align || []).slice(0, rows[0].length) };
    this.snapshot(/*coalesce*/ true); // folds rapid typing; also fires onChange
  }

  /** Add/remove the last row or column, then re-render the grid. */
  #tableMutate(act, block, content) {
    const rows = (Array.isArray(block.meta?.rows) && block.meta.rows.length ? block.meta.rows : [['', '']]).map((r) => [
      ...r,
    ]);
    const cols = rows[0]?.length || 1;
    if (act === 'addrow') rows.push(Array(cols).fill(''));
    else if (act === 'addcol') for (const r of rows) r.push('');
    else if (act === 'delrow') {
      if (rows.length <= 1) return;
      rows.pop();
    } else if (act === 'delcol') {
      if (cols <= 1) return;
      for (const r of rows) r.pop();
    } else return;
    const align = (block.meta?.align || []).slice(0, rows[0].length);
    block.meta = { ...block.meta, rows, align };
    this.#fillTable(content, block);
    this.snapshot();
  }

  #tableKeydown(e, block, content) {
    const cells = () => [...content.querySelectorAll('th, td')];
    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const list = cells();
      const i = list.indexOf(document.activeElement);
      if (i < 0) return;
      let next = i + (e.shiftKey ? -1 : 1);
      if (next >= list.length) {
        // past the last cell -> append a row, land on its first cell
        this.#tableMutate('addrow', block, content);
        this.#focusCell(cells()[i + 1]);
        return;
      }
      if (next < 0) next = 0;
      this.#focusCell(list[next]);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const list = cells();
      const i = list.indexOf(document.activeElement);
      if (i < 0) return;
      const cols = block.meta?.rows?.[0]?.length || 1;
      const below = i + cols;
      if (below >= list.length) {
        // last row -> add one and drop into the same column
        this.#tableMutate('addrow', block, content);
        this.#focusCell(cells()[below]);
      } else {
        this.#focusCell(list[below]);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.tableEditing = false;
      this.#commitTable(block, content);
      if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    }
  }

  #focusCell(cell) {
    if (!cell) return;
    cell.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false); // caret at end of the cell
    sel.removeAllRanges();
    sel.addRange(range);
  }

  rowOf(id) {
    return this.host.querySelector(`.blk-row[data-id="${id}"]`);
  }
  contentOf(id) {
    const row = this.rowOf(id);
    return row ? row.querySelector('.blk') : null;
  }
  blockById(id) {
    return this.blocks.find((b) => b.id === id) || null;
  }
  indexOfBlock(id) {
    return this.blocks.findIndex((b) => b.id === id);
  }

  // === focus / raw-mode swap ==============================================

  #enterRaw(block, content) {
    if (this.isComposing) return;
    if (content.dataset.raw === 'true') return;
    this.fillContent(content, block, /*raw*/ true);
  }

  #commit(block, content) {
    if (content.dataset.raw === 'true' || MULTILINE.has(block.type)) {
      block.text = content.textContent;
    }
  }

  syncFocused() {
    for (const [id, { kids }] of this.nests) {
      if (!kids.some((kid) => kid.isEditing())) continue;
      for (const kid of kids) kid.syncFocused();
      const block = this.blockById(id);
      const before = block?.text;
      if (block) this.#gather(block);
      if (block?.text !== before) this.sourceDirty = true;
    }
    if (!this.focusedId) return;
    const block = this.blockById(this.focusedId);
    const content = this.contentOf(this.focusedId);
    if (block && content) {
      const before = block.text;
      this.#commit(block, content);
      if (block.text !== before) this.sourceDirty = true;
    }
  }

  /** Move focus+caret into a block, re-rendering to raw first. */
  focusBlock(id, caret = 'end') {
    const block = this.blockById(id);
    const content = this.contentOf(id);
    if (!block || !content) return;
    if (this.nests.has(id)) {
      const { kids } = this.nests.get(id);
      if (this.#titleOf(block) && !(caret === 'end' && kids.length)) this.focusTitle(block, caret);
      else if (caret === 'end') kids.at(-1).focusEdge('end');
      else kids[0].focusEdge('start');
      return;
    }
    if (NONTEXT.has(block.type) || block.type === 'table') {
      this.selectedId = id;
      this.focusedId = null;
      this.#render();
      this.host.focus({ preventScroll: true }); // so Backspace/Delete reach #onKeydown
      return;
    }
    this.focusedId = id;
    this.#enterRaw(block, content);
    content.focus();
    const len = block.text.length;
    const offset = caret === 'end' ? len : caret === 'start' ? 0 : Math.max(0, Math.min(caret, len));
    this.#setCaret(content, offset);
  }

  // === caret helpers ======================================================

  /** The caret (the end of a selection) as an offset in the block's source. */
  #caretOffset(content) {
    return this.#selection(content).end;
  }

  /** The selection inside one block, as source offsets. */
  #selection(content) {
    const sel = window.getSelection();
    if (!sel?.rangeCount) return { start: 0, end: 0 };
    const range = sel.getRangeAt(0);
    if (!content.contains(range.endContainer)) return { start: 0, end: 0 };
    const end = offsetIn(content, range.endContainer, range.endOffset);
    const inside = content.contains(range.startContainer);
    return { start: inside ? offsetIn(content, range.startContainer, range.startOffset) : 0, end };
  }

  #setCaret(content, offset) {
    this.#select(content, offset, offset);
  }

  #select(content, start, end) {
    this.#reveal(content, start, end); // a hidden marker cannot hold the caret
    const from = textPosition(content, start);
    const to = end === start ? from : textPosition(content, end);
    window.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  }

  /** Show the markers around the selection. Not while the mouse is down: the text would
   * move away from under the pointer, and the caret would land somewhere else. */
  #reveal(content, start, end) {
    if (!this.range.press) openMarks(content, start, end);
  }

  /** Select source offsets [start, end) in the block that has focus. */
  selectIn(id, start, end) {
    const content = this.contentOf(id);
    if (content) this.#select(content, start, end);
  }

  #selectionCollapsed() {
    const sel = window.getSelection();
    return !sel || sel.isCollapsed;
  }

  /** Show a focused block's new text and put the selection back. */
  #showText(content, block, start, end = start) {
    if (MULTILINE.has(block.type)) content.textContent = block.text;
    else showLive(content, block.text);
    this.#select(content, start, end);
  }

  /** True for a block whose text can be selected and formatted in part. */
  hasPlainText(block) {
    if (NONTEXT.has(block.type) || block.type === 'table' || block.type === 'raw') return false;
    if (block.type === 'code') return block.meta?.lang !== 'nf-chart' && block.meta?.lang !== 'math';
    return !this.isNest(block);
  }

  // === event binding ======================================================

  #bind() {
    const on = (type, handle) => this.host.addEventListener(type, (event) => this.owns(event.target) && handle(event));
    on('focusin', (e) => this.#onFocusIn(e));
    on('focusout', (e) => this.#onFocusOut(e));
    on('input', (e) => this.#onInput(e));
    on('keydown', (e) => this.#onKeydown(e));
    on('paste', (e) => this.#onPaste(e));
    on('compositionstart', () => (this.isComposing = true));
    on('compositionend', (e) => this.#onCompositionEnd(e));
    on('mousedown', (e) => this.#onMouseDown(e));
    on('click', (e) => this.#onClick(e));
    on('copy', (e) => this.#onCopy(e));
    on('cut', (e) => this.#onCopy(e, /*cut*/ true));
    on('beforeinput', (e) => {
      const kind = FORMAT_INPUTS[e.inputType];
      if (!kind) return;
      e.preventDefault();
      this.format(kind);
    });
    this.__onSelection = () => this.selectionMoved();
    document.addEventListener('selectionchange', this.__onSelection);

    // drag reorder
    on('dragstart', (e) => this.#onDragStart(e));
    on('dragover', (e) => this.#onDragOver(e));
    on('drop', (e) => this.#onDrop(e));
    on('dragend', () => this.#endDrag());

    // Close menus when the window shifts under them — but NOT when the scroll
    // happens inside the menu itself (that would break scrolling a long menu).
    this.__onWinChange = (e) => {
      if (e && e.type === 'scroll' && (this.menu?.el.contains(e.target) || this.blockActions?.el.contains(e.target)))
        return;
      this.#closeMenu();
      this.#closeBlockActions();
    };
    window.addEventListener('resize', this.__onWinChange, true);
    window.addEventListener('scroll', this.__onWinChange, true);
  }

  /** Only one editor of the note has a selection: the others let go of theirs. */
  #claim() {
    const { root } = this;
    const last = root.current;
    root.current = this;
    if (!last || last === this || last.destroyed) return;
    last.range.end();
    last.clearMultiSelect();
    if (last.selectedId) last.rowOf(last.selectedId)?.classList.remove('blk-row--selected');
    last.selectedId = null;
  }

  #onFocusIn(e) {
    if (!formats) void loadFormats();
    this.#claim();
    if (this.range.active) return;
    const content = e.target.closest('.blk[contenteditable="true"]');
    if (!content || !this.host.contains(content)) return;
    const row = content.closest('.blk-row');
    const block = this.blockById(row.dataset.id);
    if (!block) return;
    if (this.selectedId) {
      this.selectedId = null;
      row.classList.remove('blk-row--selected');
    }
    if (this.selectedIds.size) this.clearMultiSelect();
    this.focusedId = block.id;
    // If already raw (programmatic focus via focusBlock), the caller sets the
    // caret. Otherwise this is a mouse click into a rendered block: capture the
    // click offset in the rendered text before swapping to raw so the caret
    // doesn't collapse to 0.
    if (this.isComposing || content.dataset.raw === 'true') return;
    const seen = this.#caretOffset(content);
    const offset = this.#sourceOffsetOf(block, seen);
    this.#enterRaw(block, content);
    this.#setCaret(content, offset);
  }

  /** The source offset behind the n-th character of a rendered block. */
  #sourceOffsetOf(block, seen) {
    return MULTILINE.has(block.type) ? seen : sourceOffset(inlineTokens(block.text), block.text, seen);
  }

  #onFocusOut(e) {
    if (this.destroyed) return;
    // A re-render detaches the focused block and fires a synchronous focusout on
    // stale DOM; the model is already authoritative, so never commit then.
    if (this.rendering || this.range.active) return;
    const content = e.target.closest('.blk[contenteditable="true"]');
    if (!content) return;
    if (!this.host.contains(content)) return;
    const row = content.closest('.blk-row');
    if (!row) return;
    const block = this.blockById(row.dataset.id);
    if (!block) return;
    // If focus is moving into our menu, keep raw mode (menu interaction).
    if (this.menu?.el.contains(e.relatedTarget) || this.toolbar?.el.contains(e.relatedTarget)) return;
    this.#commit(block, content);
    if (this.focusedId === block.id) this.focusedId = null;
    this.fillContent(content, block, /*raw*/ false);
    this.enhancer?.offerEdit?.(row, block, this);
    this.#closeMenu();
  }

  #onCompositionEnd(e) {
    this.isComposing = false;
    const content = e.target.closest('.blk[contenteditable="true"]');
    if (content) {
      const block = this.blockById(content.closest('.blk-row').dataset.id);
      if (block) {
        this.#commit(block, content);
        this.#afterTextChange(block, content);
      }
    }
  }

  #onInput(e) {
    const content = e.target.closest('.blk[contenteditable="true"]');
    if (!content) return;
    const block = this.blockById(content.closest('.blk-row').dataset.id);
    if (!block) return;
    if (this.isComposing) return;
    this.#commit(block, content);
    this.#afterTextChange(block, content);
  }

  /** After the text of a focused block changed: shortcuts, menus, autosave. */
  #afterTextChange(block, content) {
    this.snapshot(/*coalesce*/ true);

    // Markdown block shortcuts (only for single-line, non-multiline blocks).
    if (!MULTILINE.has(block.type) && this.#applyShortcut(block, content)) {
      this.onChange();
      return;
    }

    // Formatting follows the typing. Nothing is replaced while the shape stays the same.
    if (!MULTILINE.has(block.type)) {
      const { start, end } = this.#selection(content);
      if (showLive(content, block.text)) this.#select(content, start, end);
      else openMarks(content, start, end);
    }

    // Slash menu + [[ link autocomplete both key off the pre-caret text.
    this.#updateContextMenus(block, content);
    this.onChange();
  }

  // === markdown shortcuts =================================================

  #applyShortcut(block, content) {
    const offset = this.#caretOffset(content);
    const before = block.text.slice(0, offset);

    const set = (patch, strip) => {
      Object.assign(block, { type: patch.type, meta: patch.meta ? { ...patch.meta } : {} });
      block.text = block.text.slice(strip);
      this.#rerenderRowShell(block);
      this.focusBlock(block.id, 'start');
      this.snapshot();
      return true;
    };

    // These only fire when the trigger is the entire pre-caret text (start of block).
    const heading = /^(#{1,3})\s$/.exec(before);
    if (heading) return set({ type: 'heading', meta: { level: heading[1].length } }, heading[0].length);
    if (/^[-*]\s$/.test(before)) return set({ type: 'bullet', meta: { indent: block.meta?.indent || 0 } }, 2);
    if (/^\d+\.\s$/.test(before))
      return set({ type: 'numbered', meta: { indent: block.meta?.indent || 0 } }, before.length);
    if (/^\[[ ]?\]\s$/.test(before))
      return set({ type: 'todo', meta: { checked: false, indent: block.meta?.indent || 0 } }, before.length);
    if (/^\[x\]\s$/i.test(before))
      return set({ type: 'todo', meta: { checked: true, indent: block.meta?.indent || 0 } }, before.length);
    if (/^>\s$/.test(before)) return set({ type: 'quote' }, 2);

    // Divider: whole block is exactly ---, ***, or ___
    if (/^(?:---|\*\*\*|___)$/.test(block.text)) {
      block.type = 'divider';
      block.text = '';
      block.meta = {};
      const after = makeBlock('paragraph', '');
      this.blocks.splice(this.indexOfBlock(block.id) + 1, 0, after);
      this.focusedId = null;
      this.#render();
      this.focusBlock(after.id, 'start');
      this.snapshot();
      return true;
    }
    return false;
  }

  /** Re-render one row's shell (marker/type) without disturbing focus text. */
  #rerenderRowShell(block) {
    const row = this.rowOf(block.id);
    if (!row) return;
    if (this.blocks[this.indexOfBlock(block.id) + 1]?.meta?.under !== undefined) return this.#render();
    this.#dropNests(block.id);
    const numbers = listNumbers(this.blocks);
    const fresh = this.#buildRow(block, numbers);
    // Swapping the focused row fires a synchronous focusout on the old (raw)
    // content; the model is already authoritative, so suppress that stale commit
    // (same guard #render uses) — otherwise it clobbers block.text just set here.
    this.rendering = true;
    try {
      row.replaceWith(fresh);
    } finally {
      this.rendering = false;
    }
    this.#renumber();
  }

  #renumber() {
    const numbers = listNumbers(this.blocks);
    for (const b of this.blocks) {
      if (b.type !== 'numbered') continue;
      const marker = this.rowOf(b.id)?.querySelector('.blk-marker--num');
      if (marker) marker.textContent = (numbers.get(b.id) || 1) + '.';
    }
  }

  // === keyboard ===========================================================

  #onKeydown(e) {
    // Menu navigation takes precedence.
    if (this.menu) {
      if (this.#menuKeydown(e)) return;
    }

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      this.root.#undo();
      return;
    }
    if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault();
      this.root.#redo();
      return;
    }

    const cmd = command(e);
    const format = cmd && !e.altKey && (e.shiftKey ? FORMAT_SHIFT_KEYS : FORMAT_KEYS)[key];
    if (format || (cmd && e.shiftKey && key === 'k')) {
      if (!this.canFormat()) return;
      e.preventDefault();
      if (format) this.format(format);
      else this.#showToolbar(/*link*/ true);
      return;
    }

    if (cmd && e.shiftKey && key === 'm' && this.enhancer?.comment?.(this)) {
      e.preventDefault();
      return;
    }

    if (e.altKey && e.key === 'F10' && this.canFormat()) {
      e.preventDefault();
      this.#showToolbar().then(() => this.toolbar.focus());
      return;
    }

    // A selection over text of several blocks, or of whole blocks, comes first.
    if (this.range.active) {
      this.range.keydown(e);
      return;
    }
    if (this.selectedIds.size && this.#multiSelectKeydown(e)) return;
    if (this.blockCommand(e)) return;

    // One image, divider, date or table selected: copy, cut, delete.
    if (this.selectedId && mod && (key === 'c' || key === 'x')) {
      e.preventDefault();
      this.#copySelected();
      if (key === 'x') this.#deleteBlock(this.selectedId, /*focusPrev*/ true);
      return;
    }
    if (this.selectedId && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      this.#deleteBlock(this.selectedId, /*focusPrev*/ true);
      return;
    }

    const content = e.target.closest('.blk[contenteditable="true"]');
    if (!content) return;
    const block = this.blockById(content.closest('.blk-row').dataset.id);
    if (!block) return;
    if (this.isComposing) return;
    if (cmd && key === 'a') return this.#onSelectAll(e, block, content);
    if (cmd && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return this.#onFarArrow(e, block, content);

    switch (e.key) {
      case 'Enter':
        if (e.shiftKey) return this.#insertSoftBreak(e, block, content);
        return this.#onEnter(e, block, content);
      case 'Backspace':
        return this.#onBackspace(e, block, content);
      case 'Delete':
        return this.#onDelete(e, block, content);
      case 'Tab':
        return this.#onTab(e, block, content);
      case 'ArrowUp':
      case 'ArrowLeft':
        return this.#onArrowPrev(e, block, content);
      case 'ArrowDown':
      case 'ArrowRight':
        return this.#onArrowNext(e, block, content);
      default:
        return;
    }
  }

  /** The blocks a whole-block command is about: the selected ones, else the current one. */
  commandBlocks() {
    if (this.selectedIds.size) return this.blocks.filter((block) => this.selectedIds.has(block.id));
    const block = this.blockById(this.selectedId ?? this.focusedId ?? this.titleId);
    return block ? [block] : [];
  }

  /** Keys that act on whole blocks. Returns whether this was one. */
  blockCommand(e) {
    const mod = e.ctrlKey || e.metaKey;
    const move = e.altKey && e.shiftKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown');
    const duplicate = command(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd';
    const menu = mod && e.key === '/';
    if (!move && !duplicate && !menu) return false;
    const blocks = this.commandBlocks();
    if (!blocks.length) return false;
    e.preventDefault();
    this.syncFocused();
    if (menu) this.#openBlockActions(blocks[0]);
    else if (duplicate) this.#duplicate(blocks);
    else this.#move(blocks, e.key === 'ArrowUp' ? -1 : 1);
    return true;
  }

  /** Draw again after blocks moved, with the same block or blocks in hand. */
  #redrawWith(blocks, offset) {
    const many = this.selectedIds.size > 0;
    this.dropFocusAndRender();
    if (many) this.selectBlocks(blocks.map((block) => block.id));
    else this.focusBlock(blocks[0].id, offset);
    this.snapshot();
  }

  /** Move blocks one place up or down, keeping the caret. A list item takes its children along. */
  #move(chosen, step) {
    const blocks = this.withFamily(chosen);
    const rest = this.blocks.filter((block) => !blocks.includes(block));
    const from = this.indexOfBlock(blocks[0].id);
    let to = from + step;
    if (step > 0 && rest[from]) to = from + this.withFamily([rest[from]]).length;
    // Past everything that belongs to the block above.
    const level = LIST_TYPES.has(blocks[0].type) ? blocks[0].meta?.indent || 0 : -1;
    while (
      step < 0 &&
      to > 0 &&
      (rest[to].meta?.under !== undefined ||
        (level >= 0 && LIST_TYPES.has(rest[to].type) && (rest[to].meta?.indent || 0) > level))
    )
      to -= 1;
    if (to < 0 || to > rest.length) {
      if (this.parent) this.parent.#moveOut(this, blocks, step);
      return;
    }
    const content = this.contentOf(blocks[0].id);
    const offset = this.focusedId ? this.#caretOffset(content) : 'end';
    this.blocks = rest.toSpliced(to, 0, ...blocks);
    this.#redrawWith(chosen, offset);
    announce(`${chosen.length > 1 ? 'Blocks' : 'Block'} moved ${step < 0 ? 'up' : 'down'}.`);
  }

  /** Blocks at the edge of `kid` move on to stand before or after the block that holds them. */
  #moveOut(kid, blocks, step) {
    const holder = kid.parentBlock;
    this.root.together(() => {
      kid.#remove(blocks);
      this.blocks.splice(this.indexOfBlock(holder.id) + (step > 0 ? 1 : 0), 0, ...blocks);
      this.dropFocusAndRender();
      this.focusBlock(blocks[0].id, 'end');
      this.snapshot();
    });
    announce(`${blocks.length > 1 ? 'Blocks' : 'Block'} moved ${step < 0 ? 'up' : 'down'}.`);
  }

  /** Take blocks out of this editor, leaving something to type in. */
  #remove(blocks) {
    this.blocks = this.blocks.filter((block) => !blocks.includes(block));
    if (!this.blocks.length) this.blocks.push(makeBlock('paragraph', ''));
    this.snapshot();
  }

  #duplicate(chosen) {
    const blocks = this.withFamily(chosen);
    // A copy never takes the original's ^block-id: links must keep one target.
    const copies = blocks.map(({ type, text, meta }) => {
      const { blockId: _blockId, ...rest } = meta || {};
      return makeBlock(type, text, structuredClone(rest));
    });
    this.blocks.splice(this.indexOfBlock(blocks.at(-1).id) + 1, 0, ...copies);
    this.#redrawWith(copies, 'end');
    announce(chosen.length > 1 ? `${chosen.length} blocks duplicated.` : 'Block duplicated.');
  }

  /** Change the list level of some blocks by one step. */
  indentBlocks(blocks, step) {
    const lists = blocks.filter((block) => LIST_TYPES.has(block.type));
    if (!lists.length) return;
    for (const block of lists)
      this.#setIndent(block, Math.max(0, Math.min(MAX_INDENT, (block.meta?.indent || 0) + step)));
    const ids = blocks.map((block) => block.id);
    if (this.range.active) this.range.end();
    this.selectBlocks(ids);
    this.snapshot();
  }

  /** Select whole blocks; the host takes the keyboard. */
  selectBlocks(ids) {
    this.syncFocused();
    this.selectedIds = new Set(ids);
    this._selectAnchor = ids[0] ?? null;
    this._selectHead = ids.at(-1) ?? null;
    this.#showSelected();
  }

  /** Select every block between two. */
  selectSpan(a, b) {
    const [from, to] = [this.indexOfBlock(a), this.indexOfBlock(b)].sort((x, y) => x - y);
    this.selectBlocks(this.blocks.slice(from, to + 1).map((block) => block.id));
  }

  /** Mark the selected rows; the host takes the keyboard, and the block in edit is drawn again. */
  #showSelected() {
    this.selectedId = null;
    this.host.focus({ preventScroll: true });
    this.focusedId = null;
    this.#markRows();
    this.selectionMoved();
  }

  #markRows() {
    for (const row of this.host.children)
      row.classList.toggle(
        'blk-row--selected',
        this.selectedIds.has(row.dataset.id) || row.dataset.id === this.selectedId,
      );
  }

  selectAllBlocks() {
    this.selectBlocks(this.blocks.map((block) => block.id));
  }

  /** Ctrl/⌘+A: the block's text first, then every block. */
  #onSelectAll(e, block, content) {
    const { start, end } = this.#selection(content);
    if (start > 0 || end < block.text.length) {
      e.preventDefault();
      this.#select(content, 0, block.text.length);
      return;
    }
    e.preventDefault();
    this.selectAllBlocks();
  }

  /** Ctrl/⌘+↑/↓: the start or the end of the note. */
  #onFarArrow(e, block, content) {
    e.preventDefault();
    const up = e.key === 'ArrowUp';
    if (!e.shiftKey) return this.root.focusEdge(up ? 'start' : 'end');
    const target = up ? this.blocks[0] : this.blocks.at(-1);
    const { start, end } = this.#selection(content);
    const edge = up ? 0 : target.text.length;
    if (target === block) this.#select(content, up ? end : start, edge);
    else this.range.begin({ id: block.id, offset: up ? end : start }, { id: target.id, offset: edge });
  }

  // === inline formatting ==================================================

  /** Whether there is text in hand that a format command can change. */
  canFormat() {
    if (this.range.active || this.selectedIds.size) return true;
    const block = this.blockById(this.focusedId);
    return Boolean(block) && !MULTILINE.has(block.type);
  }

  /** Every selected stretch of text as { block, from, to }. */
  #stretches() {
    if (this.range.active) return this.range.segments().filter((part) => part.text && part.block.type !== 'code');
    if (this.selectedIds.size)
      return this.commandBlocks()
        .filter((block) => this.hasPlainText(block) && block.type !== 'code')
        .map((block) => ({ block, from: 0, to: block.text.length }));
    const block = this.blockById(this.focusedId);
    const content = block && this.contentOf(block.id);
    if (!content || MULTILINE.has(block.type)) return [];
    this.#commit(block, content);
    const { start, end } = this.#selection(content);
    return [{ block, from: start, to: end }];
  }

  /** Which marks the whole selection carries, for the toolbar. */
  activeMarks() {
    if (!formats) return [];
    const parts = this.#stretches().filter(
      (part) => part.to > part.from && part.block.text.slice(part.from, part.to).trim(),
    );
    return ['strong', 'em', 'u', 'del', 'code', 'mark'].filter(
      (kind) => parts.length && parts.every(({ block, from, to }) => formats.hasMark(block.text, from, to, kind)),
    );
  }

  /** Turn bold, italic and the rest on or off for the selection, in one undo step. */
  format(kind) {
    if (!formats) return void loadFormats().then(() => this.format(kind));
    this.#changeSelection(
      (text, from, to, on) => formats.toggleMark(text, from, to, kind, { on }),
      !this.activeMarks().includes(kind),
    );
  }

  /** Link the selection to an address, or put a link at the caret. */
  link(href) {
    if (!formats) return void loadFormats().then(() => this.link(href));
    this.#changeSelection((text, from, to) => formats.addLink(text, from, to, href));
  }

  #changeSelection(change, on) {
    if (this.range.active) this.range.edit((text, from, to) => change(text, from, to, on));
    else if (this.selectedIds.size) {
      for (const { block, to } of this.#stretches()) block.text = change(block.text, 0, to, on).text;
      this.#redrawWith(this.commandBlocks());
    } else {
      const [part] = this.#stretches();
      if (!part) return;
      const next = change(part.block.text, part.from, part.to, part.from === part.to ? undefined : on);
      part.block.text = next.text;
      this.#showText(this.contentOf(part.block.id), part.block, next.start, next.end);
      this.snapshot();
    }
    this.selectionMoved();
  }

  /** The caret or selection moved: reveal the markers it touches, and place the toolbar. */
  selectionMoved() {
    if (this.destroyed || this.isComposing) return;
    const content = this.focusedId && this.contentOf(this.focusedId);
    if (content?.contains(window.getSelection().anchorNode)) {
      const { start, end } = this.#selection(content);
      this.#reveal(content, start, end);
    }
    const chosen = this.canFormat() && (this.range.active || this.selectedIds.size || !this.#selectionCollapsed());
    if (chosen && this.host.contains(document.activeElement)) {
      clearTimeout(this.__toolbarTimer);
      this.__toolbarTimer = setTimeout(() => this.#showToolbar(), 200);
    } else if (!this.toolbar?.busy()) {
      clearTimeout(this.__toolbarTimer);
      this.toolbar?.hide();
    }
  }

  /** Remember the selection while the toolbar takes the keyboard; the result puts it back. */
  holdSelection() {
    if (this.range.active) {
      const { anchor, focus } = this.range;
      return () => {
        this.host.focus({ preventScroll: true });
        this.range.select({ id: anchor.block.id, offset: anchor.offset }, { id: focus.block.id, offset: focus.offset });
      };
    }
    const content = this.focusedId && this.contentOf(this.focusedId);
    if (!content) return () => this.host.focus({ preventScroll: true });
    const { start, end } = this.#selection(content);
    return () => {
      if (!content.isConnected) return;
      content.focus({ preventScroll: true });
      this.#select(content, start, end);
    };
  }

  /** Where the toolbar goes: the selected text, or the first selected block. */
  selectionRect() {
    if (this.selectedIds.size) return this.rowOf(this.commandBlocks()[0].id)?.getBoundingClientRect() ?? null;
    const sel = window.getSelection();
    if (!sel.rangeCount || !this.host.contains(sel.anchorNode)) return null;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    return rect.height ? rect : (this.rowOf(this.focusedId)?.getBoundingClientRect() ?? null);
  }

  /** The block actions, for everything the selection touches. */
  openActions() {
    if (this.range.active) this.selectBlocks(this.range.segments().map(({ block }) => block.id));
    const [block] = this.commandBlocks();
    if (!block) return;
    this.syncFocused();
    this.toolbar?.hide();
    this.#openBlockActions(block);
  }

  /** Ask for an address beside the caret. */
  askAddress(done) {
    return this.#showToolbar(true, done);
  }

  async #showToolbar(link = false, done = null) {
    this.toolbar ??= new (await import('./block-toolbar.js')).BlockToolbar(this);
    if (this.destroyed) this.toolbar.destroy();
    else if (done) this.toolbar.show({ link, done });
    else if (link || (this.range.press === null && this.canFormat())) this.toolbar.show({ link });
  }

  #onEnter(e, block, content) {
    e.preventDefault();
    this.#commit(block, content); // sync DOM -> model before we split from block.text
    const { start: offset, end } = this.#selection(content);
    if (end > offset) {
      block.text = block.text.slice(0, offset) + block.text.slice(end);
      this.#showText(content, block, offset);
    }

    // ``` on its own -> code block
    if (block.type === 'paragraph') {
      const fence = /^```(\w*)$/.exec(block.text);
      if (fence) {
        block.type = 'code';
        block.meta = { lang: fence[1] };
        block.text = '';
        this.#rerenderRowShell(block);
        this.focusBlock(block.id, 'start');
        this.snapshot();
        return;
      }
    }

    if (MULTILINE.has(block.type)) {
      // Exit on a trailing blank line, else insert a newline.
      if (offset === block.text.length && block.text.endsWith('\n')) {
        block.text = block.text.replace(/\n$/, '');
        const after = makeBlock('paragraph', '');
        this.blocks.splice(this.indexOfBlock(block.id) + 1, 0, after);
        this.dropFocusAndRender();
        this.focusBlock(after.id, 'start');
        this.snapshot();
      } else {
        this.#insertText(content, block, '\n');
      }
      return;
    }

    const before = block.text.slice(0, offset);
    const after = block.text.slice(offset);

    // Enter on the empty last line inside a callout, quote, toggle or list item goes on after it.
    if (this.parent && !block.text && block.type === 'paragraph' && this.#isExit(block)) {
      const holder = this.parentBlock;
      this.root.together(() => {
        this.#remove([block]);
        this.parent.addAfter(holder);
      });
      return;
    }

    // Enter on an empty list item exits the list.
    if (LIST_TYPES.has(block.type) && block.text.trim() === '') {
      block.type = 'paragraph';
      block.meta = {};
      this.#rerenderRowShell(block);
      this.focusBlock(block.id, 'start');
      this.snapshot();
      return;
    }

    // A synced block stays one block: Enter is a line break in it.
    if (this.opts.single && !this.parent) return this.#insertText(content, block, '\n');

    block.text = before;
    let newType = 'paragraph';
    let newMeta = {};
    if (LIST_TYPES.has(block.type)) {
      newType = block.type;
      newMeta = { ...block.meta };
      if (newType === 'todo') newMeta.checked = false;
    }
    const nb = makeBlock(newType, after, newMeta);
    // What stands under an item stays with it when the caret was at its end.
    const under = !after && this.#under(block) ? 1 : 0;
    this.blocks.splice(this.indexOfBlock(block.id) + 1 + under, 0, nb);
    this.dropFocusAndRender();
    this.focusBlock(nb.id, 'start');
    this.snapshot();
  }

  /** The empty last block of an inside that Enter leaves. A column is left with the arrows. */
  #isExit(block) {
    return this.blocks.length > 1 && this.blocks.at(-1) === block && nestOf(this.parentBlock)?.kind !== 'columns';
  }

  #onBackspace(e, block, content) {
    const offset = this.#caretOffset(content);
    if (offset !== 0 || !this.#selectionCollapsed()) return; // normal char delete
    e.preventDefault();

    // First Backspace demotes a styled block back to paragraph.
    if (block.type !== 'paragraph' && !MULTILINE.has(block.type)) {
      block.type = 'paragraph';
      block.meta = {};
      this.#rerenderRowShell(block);
      this.focusBlock(block.id, 'start');
      this.snapshot();
      return;
    }

    // Merge into previous block.
    const idx = this.indexOfBlock(block.id);
    if (idx <= 0) {
      if (this.parent && MULTILINE.has(block.type) === false) this.parent.unwrap(this.parentBlock, block);
      return;
    }
    const prev = this.blocks[idx - 1];
    if (this.isNest(prev)) {
      // Into the block above; an empty line is gone with it.
      if (!block.text) {
        this.blocks.splice(idx, 1);
        this.dropFocusAndRender();
        this.snapshot();
      }
      this.focusBlock(prev.id, 'end');
      return;
    }
    if (NONTEXT.has(prev.type)) {
      this.#deleteBlock(prev.id, false);
      this.focusBlock(block.id, 'start');
      return;
    }
    if (prev.type === 'table') {
      this.focusBlock(prev.id, 'end'); // select the table rather than merging text into it
      return;
    }
    if (MULTILINE.has(prev.type)) {
      this.focusBlock(prev.id, 'end'); // don't merge into code
      return;
    }
    const joinAt = prev.text.length;
    prev.text = prev.text + block.text;
    this.blocks.splice(idx, 1);
    this.focusedId = null;
    this.#render();
    this.focusBlock(prev.id, joinAt);
    this.snapshot();
  }

  #onDelete(e, block, content) {
    const offset = this.#caretOffset(content);
    if (offset !== block.text.length || !this.#selectionCollapsed()) return;
    const idx = this.indexOfBlock(block.id);
    if (idx >= this.blocks.length - 1) return;
    const next = this.blocks[idx + 1];
    if (NONTEXT.has(next.type)) {
      e.preventDefault();
      this.#deleteBlock(next.id, false);
      this.focusBlock(block.id, offset);
      return;
    }
    if (MULTILINE.has(block.type) || MULTILINE.has(next.type) || this.isNest(next)) return;
    e.preventDefault();
    const joinAt = block.text.length;
    block.text = block.text + next.text;
    this.blocks.splice(idx + 1, 1);
    this.focusedId = null;
    this.#render();
    this.focusBlock(block.id, joinAt);
    this.snapshot();
  }

  #onTab(e, block, content) {
    e.preventDefault();
    if (LIST_TYPES.has(block.type)) {
      const cur = block.meta?.indent || 0;
      const next = e.shiftKey ? Math.max(0, cur - 1) : Math.min(MAX_INDENT, cur + 1);
      this.#setIndent(block, next);
      const off = this.#caretOffset(content);
      if (e.shiftKey && !cur && this.parent) return this.parent.takeOut(this, block);
      this.#rerenderRowShell(block);
      this.focusBlock(block.id, off);
      this.snapshot();
    } else if (MULTILINE.has(block.type)) this.#insertText(content, block, '  ');
    else if (e.shiftKey) this.parent?.takeOut(this, block);
    else if (!this.nestUnder([block])) this.#insertText(content, block, '  ');
  }

  #onArrowPrev(e, block, content) {
    const offset = this.#caretOffset(content);
    const beforeCaret = block.text.slice(0, offset);
    const inFirstLine = !beforeCaret.includes('\n');
    if (e.key === 'ArrowLeft' && (offset !== 0 || e.altKey)) return;
    if (e.key === 'ArrowUp' && !inFirstLine) return;
    const idx = this.indexOfBlock(block.id);
    if (idx <= 0 || this.isNest(this.blocks[idx - 1])) {
      if (idx <= 0 && !this.parent) return;
      e.preventDefault();
      if (!e.shiftKey) this.focusBeside(block, -1);
      else if (idx <= 0) this.parent.selectBlocks([this.parentBlock.id]);
      else this.selectBlocks([this.blocks[idx - 1].id, block.id]);
      return;
    }
    const prev = this.blocks[idx - 1];
    if (e.shiftKey) return this.#spanTo(e, block, content, prev, this.hasPlainText(prev) ? prev.text.length : 0);
    e.preventDefault();
    this.focusBlock(prev.id, 'end');
  }

  #onArrowNext(e, block, content) {
    const offset = this.#caretOffset(content);
    const afterCaret = block.text.slice(offset);
    const inLastLine = !afterCaret.includes('\n');
    if (e.key === 'ArrowRight' && (offset !== block.text.length || e.altKey)) return;
    if (e.key === 'ArrowDown' && !inLastLine) return;
    const idx = this.indexOfBlock(block.id);
    if (idx >= this.blocks.length - 1 || this.isNest(this.blocks[idx + 1])) {
      if (idx >= this.blocks.length - 1 && !this.parent) return;
      e.preventDefault();
      if (!e.shiftKey) this.focusBeside(block, 1);
      else if (idx >= this.blocks.length - 1) this.parent.selectBlocks([this.parentBlock.id]);
      else this.selectBlocks([block.id, this.blocks[idx + 1].id]);
      return;
    }
    const next = this.blocks[idx + 1];
    if (e.shiftKey) return this.#spanTo(e, block, content, next, e.key === 'ArrowDown' ? next.text.length : 0);
    e.preventDefault();
    this.focusBlock(next.id, 'start');
  }

  /** Shift+arrow at a block's edge carries the selection into the next block. */
  #spanTo(e, block, content, other, offset) {
    e.preventDefault();
    this.#commit(block, content);
    const sel = window.getSelection();
    const anchor = { id: block.id, offset: offsetIn(content, sel.anchorNode, sel.anchorOffset) };
    this.range.begin(anchor, { id: other.id, offset });
  }

  #insertSoftBreak(e, block, content) {
    e.preventDefault();
    this.#insertText(content, block, '\n');
  }

  /** Put literal text at the caret, over anything selected. */
  #insertText(content, block, text) {
    const { start, end } = this.#selection(content);
    block.text = block.text.slice(0, start) + text + block.text.slice(end);
    this.#showText(content, block, start + text.length);
    this.snapshot(true);
  }

  // Re-render after a structural change. Does NOT re-commit the DOM: callers
  // must have already made block.text authoritative (the DOM still shows the
  // pre-split text, so committing here would clobber the split).
  dropFocusAndRender() {
    this.focusedId = null;
    this.#render();
  }

  #deleteBlock(id, focusPrev) {
    const idx = this.indexOfBlock(id);
    if (idx < 0) return;
    this.blocks.splice(idx, 1);
    if (this.blocks.length === 0) this.blocks.push(makeBlock('paragraph', ''));
    this.selectedId = null;
    this.focusedId = null;
    this.#render();
    const target = this.blocks[Math.max(0, idx - (focusPrev ? 1 : 0))];
    if (target && !NONTEXT.has(target.type)) this.focusBlock(target.id, focusPrev ? 'end' : 'start');
    this.snapshot();
    this.onChange();
  }

  // === mouse / click ======================================================

  #onMouseDown(e) {
    // Let wikilink clicks navigate instead of entering edit mode.
    if (e.target.closest('a[data-wikilink], a.bookmark')) {
      e.preventDefault();
      return;
    }
    // Shift+click selects a contiguous range of blocks (multi-select).
    if (e.shiftKey && !e.target.closest('.blk-gutter')) {
      const row = e.target.closest('.blk-row');
      if (row) {
        e.preventDefault();
        // From outside, the whole block that holds this one is meant.
        if (this.parent && !this.isEditing()) this.parent.#selectRangeTo(this.parentBlock.id);
        else this.#selectRangeTo(row.dataset.id);
        return;
      }
    }
    // Ctrl/⌘+click adds a block to the selection or takes it out.
    if (command(e) && !e.target.closest('.blk-gutter, a')) {
      const row = e.target.closest('.blk-row');
      if (row) {
        e.preventDefault();
        const chosen = new Set(this.selectedIds.size ? this.selectedIds : [this.focusedId ?? row.dataset.id]);
        if (this.selectedIds.has(row.dataset.id)) chosen.delete(row.dataset.id);
        else chosen.add(row.dataset.id);
        this.selectBlocks(this.blocks.map((block) => block.id).filter((id) => chosen.has(id)));
        return;
      }
    }
    // A plain click elsewhere clears any multi-selection.
    if (this.selectedIds.size && !e.target.closest('.blk-gutter')) this.clearMultiSelect();
    // Clicking a non-text block (divider/date/image) selects it — but a click on
    // the date chip opens its picker, and the gutter has its own handlers.
    const ntRow = e.target.closest(
      '.blk-row[data-type="divider"], .blk-row[data-type="date"], .blk-row[data-type="image"]',
    );
    if (ntRow && !e.target.closest('.blk-gutter') && !e.target.closest('.blk-date')) {
      e.preventDefault();
      this.syncFocused();
      this.selectedId = ntRow.dataset.id;
      this.focusedId = null;
      this.#render();
      this.host.focus({ preventScroll: true }); // copy, cut and Delete come here
    }
  }

  #onClick(e) {
    const bookmark = e.target.closest('a.bookmark');
    if (bookmark) {
      e.preventDefault();
      window.open(bookmark.href, '_blank', 'noopener');
      return;
    }
    const link = e.target.closest('a[data-wikilink]');
    if (link) {
      e.preventDefault();
      this.onOpenWikilink(link.dataset.wikilink, link.dataset.fragment || null);
      return;
    }
    const check = e.target.closest('.blk-check');
    if (check) {
      const block = this.blockById(check.closest('.blk-row').dataset.id);
      if (block) {
        block.meta = { ...block.meta, checked: !block.meta?.checked };
        check.classList.toggle('is-checked');
        check.setAttribute('aria-checked', String(!!block.meta.checked));
        this.snapshot();
        this.onChange();
      }
      return;
    }
    const dateChip = e.target.closest('.blk-date');
    if (dateChip) {
      const row = dateChip.closest('.blk-row');
      const block = this.blockById(row.dataset.id);
      if (block) this.#openDateEditor(row, block);
      return;
    }
    const add = e.target.closest('.blk-add');
    if (add) {
      const row = add.closest('.blk-row');
      const idx = this.indexOfBlock(row.dataset.id);
      const nb = makeBlock('paragraph', '');
      this.blocks.splice(idx + 1, 0, nb);
      this.#render();
      this.focusBlock(nb.id, 'start');
      const content = this.contentOf(nb.id);
      this.#openMenu('slash', nb, content, null);
      this.snapshot();
      return;
    }
    const handle = e.target.closest('.blk-handle');
    if (handle) {
      const row = handle.closest('.blk-row');
      const block = this.blockById(row.dataset.id);
      if (NONTEXT.has(block.type) || block.type === 'table') this.focusBlock(block.id); // selects it
      this.#openBlockActions(block);
      return;
    }
  }

  /** Inline native date picker for a date block. */
  #openDateEditor(row, block) {
    const content = row.querySelector('.blk');
    if (!content) return;
    const input = el('input', 'blk-date-input');
    input.type = 'date';
    input.value = block.meta?.date || todayISO();
    content.innerHTML = '';
    content.appendChild(input);
    this.datePickerOpen = true; // keep isEditing() true so a refresh won't tear us down
    input.focus();
    if (input.showPicker) {
      try {
        input.showPicker();
      } catch {
        /* not supported / blocked */
      }
    }
    let restored = false;
    const restore = () => {
      // Replacing a focused date input triggers its blur handler. Guard the
      // restore so change -> render -> blur cannot re-enter fillContent while
      // the browser is already removing that same input node.
      if (restored) return;
      restored = true;
      this.datePickerOpen = false;
      this.fillContent(content, block, false);
    };
    input.addEventListener('change', () => {
      if (input.value) {
        block.meta = { ...block.meta, date: input.value };
        this.snapshot();
        this.onChange();
      }
      restore();
    });
    input.addEventListener('blur', () => {
      if (content.contains(input)) restore();
    });
  }
  // === slash menu + [[ autocomplete =======================================

  #updateContextMenus(block, content) {
    const offset = this.#caretOffset(content);
    const before = block.text.slice(0, offset);

    // [[ link autocomplete (unclosed [[ before caret)
    const link = /\[\[([^\]\n]*)$/.exec(before);
    if (link) {
      this.#openMenu('link', block, content, {
        query: link[1],
        from: offset - link[0].length,
        to: offset,
      });
      return;
    }

    // @ opens the same list, for a link to a note
    const mention = /(?:^|\s)@((?!\s)[^@\]\n]{0,40})$/.exec(before);
    if (mention && !MULTILINE.has(block.type) && !/^(?:due|date)\(/.test(mention[1])) {
      this.#openMenu('link', block, content, { query: mention[1], from: offset - mention[1].length - 1, to: offset });
      return;
    }

    // /slash (start-of-block or after whitespace)
    const slash = /(^|\s)\/([\w]*)$/.exec(before);
    if (slash && !MULTILINE.has(block.type)) {
      const token = '/' + slash[2];
      this.#openMenu('slash', block, content, {
        query: slash[2],
        from: offset - token.length,
        to: offset,
      });
      return;
    }

    if (this.menu) this.#closeMenu();
  }

  // ARIA 1.2 combobox: focus stays in the block, which becomes a combobox that
  // controls the listbox while it is open; aria-activedescendant tells screen
  // readers which option is active.
  #openMenu(kind, block, content, range) {
    if (!this.menu || this.menu.kind !== kind || this.menu.blockId !== block.id) {
      this.#closeMenu();
      const box = el('div', 'blk-menu');
      box.id = `blk-menu-${uid()}`;
      box.setAttribute('role', 'listbox');
      box.setAttribute('aria-label', kind === 'slash' ? 'Block types' : 'Notes to link');
      document.body.appendChild(box);
      this.menu = { kind, el: box, blockId: block.id, index: 0, items: [], range, query: null, owner: content };
      content.setAttribute('role', 'combobox');
      content.setAttribute('aria-label', kind === 'slash' ? 'Filter block types' : 'Filter notes to link');
      content.setAttribute('aria-autocomplete', 'list');
      content.setAttribute('aria-expanded', 'true');
      content.setAttribute('aria-controls', box.id);
    } else {
      this.menu.range = range;
    }
    const query = range?.query ?? '';
    if (query !== this.menu.query) this.menu.index = 0; // a new filter starts at its best match
    this.menu.query = query;
    this.menu.items = kind === 'slash' ? this.#slashItems(query) : this.#linkItems(query);
    if (this.menu.items.length === 0) {
      this.#closeMenu();
      return;
    }
    if (this.menu.index >= this.menu.items.length) this.menu.index = 0;
    this.#renderMenu(content);
  }

  #slashItems(query) {
    const q = (query || '').toLowerCase();
    return SLASH_ITEMS.filter((it) => !q || it.label.toLowerCase().includes(q) || it.key.includes(q));
  }

  #linkItems(query) {
    const q = (query || '').toLowerCase();
    return this.getTitles()
      .filter((t) => !q || t.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({ key: t, label: t }));
  }

  #renderMenu(_content) {
    const m = this.menu;
    const option = (it, i) => `
        <button type="button" class="blk-menu__item" role="option" id="${m.el.id}-${i}" data-i="${i}" aria-selected="false" tabindex="-1">
          ${it.icon ? icon(it.icon, { className: 'blk-menu__icon' }) : ''}
          <span class="blk-menu__text"><span class="blk-menu__label">${escapeHtml(it.label)}</span>${
            it.hint ? `<span class="blk-menu__hint">${escapeHtml(it.hint)}</span>` : ''
          }</span>
        </button>`;
    const indexed = m.items.map((it, i) => [it, i]);
    m.el.innerHTML =
      m.kind === 'slash'
        ? SLASH_GROUPS.map((group) => {
            const members = indexed.filter(([it]) => it.group === group.id);
            if (!members.length) return '';
            return `<div class="blk-menu__group" role="group" aria-labelledby="blk-menu-group-${group.id}">
          <div class="blk-menu__group-label" id="blk-menu-group-${group.id}" aria-hidden="true">${group.label}</div>
          ${members.map(([it, i]) => option(it, i)).join('')}
        </div>`;
          }).join('')
        : indexed.map(([it, i]) => option(it, i)).join('');
    // Keep focus in the editable block: prevent the menu from stealing it.
    m.el.querySelectorAll('.blk-menu__item').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        m.index = Number(btn.dataset.i);
        this.#chooseMenu();
      });
    });
    this.#positionMenu();
    this.#setMenuIndex(m.index);
  }

  /** Mark option `index` active and keep it in view. */
  #setMenuIndex(index) {
    const m = this.menu;
    m.index = index;
    const box = m.el;
    for (const option of box.querySelectorAll('.blk-menu__item')) {
      const active = Number(option.dataset.i) === index;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
      if (!active) continue;
      // Scroll the menu itself; scrollIntoView could scroll the page, and a
      // page scroll closes the menu.
      const top = option.offsetTop;
      const bottom = top + option.offsetHeight;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
      m.owner?.setAttribute('aria-activedescendant', option.id);
    }
  }

  #positionMenu() {
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const rect = sel.getRangeAt(0).getClientRects()[0] || sel.getRangeAt(0).getBoundingClientRect();
    const box = this.menu.el;
    const top = rect.bottom + 6;
    const maxLeft = window.innerWidth - box.offsetWidth - 12;
    // Whole pixels: the enter animation composites the menu, and a fractional
    // offset would then shift its text by a subpixel.
    box.style.top = `${Math.round(Math.min(top, window.innerHeight - box.offsetHeight - 8))}px`;
    box.style.left = `${Math.round(Math.max(8, Math.min(rect.left, maxLeft)))}px`;
  }

  #menuKeydown(e) {
    const m = this.menu;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.#setMenuIndex((m.index + 1) % m.items.length);
        return true;
      case 'ArrowUp':
        e.preventDefault();
        this.#setMenuIndex((m.index - 1 + m.items.length) % m.items.length);
        return true;
      case 'Enter':
      case 'Tab':
        e.preventDefault();
        this.#chooseMenu();
        return true;
      case 'Escape':
        e.preventDefault();
        this.#closeMenu();
        return true;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
        // Close the menu and let the caret move within the block, but do NOT
        // fall through to cross-block navigation.
        this.#closeMenu();
        return true;
      default:
        return false;
    }
  }

  #chooseMenu() {
    const m = this.menu;
    if (!m) return;
    const block = this.blockById(m.blockId);
    const content = this.contentOf(m.blockId);
    const item = m.items[m.index];
    if (!block || !content || !item) return this.#closeMenu();

    if (m.kind === 'link') {
      const insert = `[[${item.label}]]`;
      const text = block.text.slice(0, m.range.from) + insert + block.text.slice(m.range.to);
      block.text = text;
      this.#showText(content, block, m.range.from + insert.length);
      this.#closeMenu();
      this.snapshot();
      this.onChange();
      return;
    }

    // slash: strip the /token if present, then apply the block type
    if (m.range) {
      block.text = block.text.slice(0, m.range.from) + block.text.slice(m.range.to);
    }
    this.#closeMenu();
    const spec = item.apply;
    if (spec.wrap) {
      const all = [block, ...(m.also ?? [])].filter((other) => this.blocks.includes(other));
      this.#wrap(all, spec);
      return;
    }
    const also = (m.also ?? []).filter((other) => this.blocks.includes(other));
    if (
      also.length &&
      typeof spec.text !== 'string' &&
      !['bookmark', 'collection', 'image', 'table'].includes(spec.type) &&
      !NONTEXT.has(spec.type)
    ) {
      for (const other of [block, ...also])
        Object.assign(other, {
          type: spec.type,
          meta: { ...spec.meta, ...(LIST_TYPES.has(spec.type) && { indent: other.meta?.indent || 0 }) },
        });
      this.selectedIds = new Set([block, ...also].map((other) => other.id));
      this.#redrawWith([block, ...also]);
      return;
    }
    if (spec.type === 'bookmark') {
      this.#showText(content, block, block.text.length);
      this.enhancer?.newBookmark?.(block, this);
      return;
    }
    if (spec.type === 'collection') {
      this.#showText(content, block, block.text.length);
      this.enhancer?.newCollection?.(block, this);
      return;
    }

    // Image: open a file picker and insert a filled image block on choose (no
    // persistent empty block). URL images can still be typed as ![alt](url).
    if (spec.type === 'image') {
      this.#pickAndInsertImage(block);
      return;
    }

    // Table: convert this block into an editable 2×2 grid and focus the first cell.
    if (spec.type === 'table') {
      block.type = 'table';
      block.text = '';
      block.meta = {
        rows: [
          ['', ''],
          ['', ''],
        ],
        align: ['', ''],
      };
      // Guarantee a trailing paragraph so there's somewhere to type below the table.
      if (this.indexOfBlock(block.id) === this.blocks.length - 1) this.blocks.push(makeBlock('paragraph', ''));
      this.focusedId = null;
      this.selectedId = null;
      this.#render();
      this.#focusCell(this.contentOf(block.id)?.querySelector('th, td'));
      this.snapshot();
      this.onChange();
      return;
    }

    if (NONTEXT.has(spec.type)) {
      // divider / date: non-text blocks; insert a fresh paragraph after so the
      // caret has somewhere to go.
      block.type = spec.type;
      block.text = '';
      block.meta = spec.type === 'date' ? { date: todayISO() } : {};
      const after = makeBlock('paragraph', '');
      this.blocks.splice(this.indexOfBlock(block.id) + 1, 0, after);
      this.focusedId = null;
      this.selectedId = null;
      this.#render();
      this.focusBlock(after.id, 'start');
    } else {
      block.type = spec.type;
      block.meta = spec.meta ? { ...spec.meta, indent: block.meta?.indent || 0 } : {};
      if (spec.type === 'code') block.meta = { lang: spec.meta?.lang || '' };
      if (typeof spec.text === 'string') block.text = spec.text; // callout / table scaffold
      if (spec.meta?.lang && this.indexOfBlock(block.id) === this.blocks.length - 1) {
        // A chart shows no text line of its own, so leave one below it to type in.
        this.blocks.push(makeBlock('paragraph', ''));
        this.#render();
      }
      this.#rerenderRowShell(block);
      this.focusBlock(block.id, spec.text ? 'end' : 'start');
    }
    this.snapshot();
    this.onChange();
  }

  // === block action menu (gutter handle, Ctrl/⌘+/) ==========================

  #openBlockActions(block) {
    this.#closeMenu();
    this.#closeBlockActions();
    const row = this.rowOf(block.id);
    if (!row) return;
    const blocks = this.selectedIds.has(block.id) ? this.commandBlocks() : [block];
    const first = this.indexOfBlock(blocks[0].id);
    const actions = [
      blocks.every((entry) => !NONTEXT.has(entry.type) && entry.type !== 'table' && !this.isNest(entry)) && {
        id: 'turn-into',
        icon: 'repeat',
        label: 'Turn into…',
      },
      blocks.length === 1 && this.isNest(block) && { id: 'ungroup', icon: 'ungroup', label: 'Ungroup' },
      { id: 'duplicate', icon: 'copy', label: 'Duplicate', hint: MAC ? '⌘ D' : 'Ctrl D' },
      { id: 'move-up', icon: 'arrow-up', label: 'Move up', hint: 'Alt Shift ↑', disabled: first === 0 && !this.parent },
      {
        id: 'move-down',
        icon: 'arrow-down',
        label: 'Move down',
        hint: 'Alt Shift ↓',
        disabled: !this.parent && first + this.withFamily(blocks).length === this.blocks.length,
      },
      ...(this.enhancer?.blockActions?.(blocks, this) ?? []),
      { id: 'delete', icon: 'trash-2', label: 'Delete', danger: true },
    ].filter(Boolean);
    const box = el('div', 'blk-actions');
    box.setAttribute('role', 'menu');
    box.setAttribute('aria-label', 'Block actions');
    box.innerHTML = actions
      .map(
        (a) =>
          `<button type="button" class="blk-actions__item${a.danger ? ' blk-actions__item--danger' : ''}" role="menuitem" tabindex="-1" data-action="${a.id}"${a.disabled ? ' disabled' : ''}>${icon(a.icon)}<span>${a.label}</span>${a.hint ? `<span class="menu__hint">${a.hint}</span>` : ''}</button>`,
      )
      .join('');
    document.body.appendChild(box);
    const anchor = (row.querySelector('.blk-handle') || row).getBoundingClientRect();
    box.style.left = `${Math.round(Math.max(8, Math.min(anchor.right + 4, window.innerWidth - box.offsetWidth - 8)))}px`;
    box.style.top = `${Math.round(Math.max(8, Math.min(anchor.top, window.innerHeight - box.offsetHeight - 8)))}px`;
    const items = () => [...box.querySelectorAll('[role="menuitem"]:not(:disabled)')];
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        this.#closeBlockActions();
        if (blocks.length > 1) this.selectBlocks(blocks.map((entry) => entry.id));
        else this.focusBlock(block.id, 'end');
        return;
      }
      moveMenuFocus(e, items());
    });
    box.addEventListener('click', (e) => {
      const item = e.target.closest('[data-action]');
      if (!item || item.disabled) return;
      const { run } = actions.find((action) => action.id === item.dataset.action);
      if (!run) return this.#runBlockAction(item.dataset.action, blocks);
      this.#closeBlockActions();
      run();
    });
    const outside = (e) => {
      if (!box.contains(e.target)) this.#closeBlockActions();
    };
    document.addEventListener('pointerdown', outside, true);
    this.blockActions = { el: box, blockId: block.id, outside };
    items()[0]?.focus();
  }

  #closeBlockActions() {
    const open = this.blockActions;
    if (!open) return;
    document.removeEventListener('pointerdown', open.outside, true);
    open.el.remove();
    this.blockActions = null;
  }

  #runBlockAction(action, blocks) {
    this.#closeBlockActions();
    if (!blocks.every((block) => this.blocks.includes(block))) return;
    const [block] = blocks;
    if (action === 'turn-into') {
      const rest = blocks.slice(1);
      this.focusBlock(block.id, 'end');
      this.#openMenu('slash', block, this.contentOf(block.id), null);
      if (this.menu) this.menu.also = rest;
    } else if (action === 'ungroup') this.unwrap(block);
    else if (action === 'delete') {
      if (this.withFamily(blocks).length > 1) {
        this.selectedIds = new Set(this.withFamily(blocks).map((entry) => entry.id));
        this.#deleteSelected();
      } else this.#deleteBlock(block.id, this.indexOfBlock(block.id) > 0);
      announce(blocks.length > 1 ? `${blocks.length} blocks deleted.` : 'Block deleted.');
    } else if (action === 'duplicate') this.#duplicate(blocks);
    else this.#move(blocks, action === 'move-up' ? -1 : 1);
  }

  #closeMenu() {
    if (this.menu) {
      for (const name of [
        'role',
        'aria-label',
        'aria-autocomplete',
        'aria-expanded',
        'aria-controls',
        'aria-activedescendant',
      ])
        this.menu.owner?.removeAttribute(name);
      this.menu.el.remove();
      this.menu = null;
    }
  }

  // === images =============================================================

  /** First image File in a clipboard/drag DataTransfer, or null. */
  imageFileFrom(dt) {
    if (!dt) return null;
    const files = dt.files ? [...dt.files] : [];
    const fromItems = dt.items
      ? [...dt.items].filter((it) => it.kind === 'file' && /^image\//.test(it.type)).map((it) => it.getAsFile())
      : [];
    return files.concat(fromItems).find((f) => f && /^image\//.test(f.type)) || null;
  }

  /** Open a native file picker and insert a downscaled image block. */
  #pickAndInsertImage(block) {
    this.#cleanupImagePicker(); // never leave a prior picker/listener around
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    document.body.appendChild(input);
    this.__imgInput = input;
    this.imageBusy = true; // keep isEditing() true so a background refresh won't tear us down

    const done = () => {
      this.imageBusy = false;
      this.#cleanupImagePicker();
    };
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) {
        done();
        return;
      }
      this.insertImageFromFile(file, block).finally(done);
    });
    // Modern browsers fire 'cancel' on a dismissed file dialog; the window 'focus'
    // fallback covers browsers that don't. Either way imageBusy is released.
    input.addEventListener('cancel', () => done());
    this.__imgOnFocus = () => {
      if (this.__imgOnFocus) {
        window.removeEventListener('focus', this.__imgOnFocus);
      }
      setTimeout(() => {
        if (this.imageBusy && !input.files?.length) done();
      }, 400);
    };
    window.addEventListener('focus', this.__imgOnFocus);
    input.click();
  }

  async insertImageFromFile(file, block) {
    this.imageBusy = true;
    try {
      const src = await fileToBannerDataURL(file); // downscales to a compact data URL
      if (this.destroyed) return; // note was switched away mid-downscale — drop, don't corrupt
      this.#insertImageBlock(block, src, file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      console.warn('[image] could not use that file:', err?.message || err);
    } finally {
      this.imageBusy = false;
    }
  }

  /** Insert an image block near `block` (replacing it if it's an empty paragraph). */
  #insertImageBlock(block, src, alt) {
    if (this.destroyed) return;
    // Alt must survive RE.image on reload: strip ] and newlines (they'd break the round-trip).
    const cleanAlt = String(alt || '')
      .replace(/[\]\r\n]+/g, ' ')
      .trim();
    const img = makeBlock('image', '', { src, alt: cleanAlt });
    const idx = this.indexOfBlock(block.id);
    if (idx < 0) {
      this.blocks.push(img);
    } else if (block.type === 'paragraph' && block.text.trim() === '') {
      this.blocks.splice(idx, 1, img);
    } else {
      this.blocks.splice(idx + 1, 0, img);
    }
    // Guarantee a trailing text block to continue typing in.
    if (this.indexOfBlock(img.id) === this.blocks.length - 1) {
      this.blocks.push(makeBlock('paragraph', ''));
    }
    this.selectedId = null;
    this.focusedId = null;
    this.#render();
    this.snapshot();
    this.onChange();
  }

  // === paste ==============================================================

  /** Copy and cut keep the formatting: Markdown as text, and HTML for other apps. */
  #onCopy(e, cut = false) {
    if (e.target.closest?.('th, td, input, textarea')) return;
    const block = this.blockById(this.focusedId);
    let markdown = '';
    if (this.range.active) markdown = this.range.markdown();
    else if (block && !MULTILINE.has(block.type)) {
      const [part] = this.#stretches();
      markdown = part ? part.block.text.slice(part.from, part.to) : '';
    }
    if (!markdown) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', markdown);
    e.clipboardData.setData('text/html', renderMarkdown(markdown, this.#renderOptions()));
    if (!cut) return;
    if (this.range.active) this.range.replace('');
    else this.#insertText(this.contentOf(block.id), block, '');
  }

  #onPaste(e) {
    if (e.target.closest?.('th, td, input, textarea')) return;
    const dt = e.clipboardData || window.clipboardData;
    const file = this.imageFileFrom(dt);
    const text = dt.getData('text/plain').replace(/\r\n?/g, '\n');
    const whole = this.selectedIds.size > 0 || Boolean(this.selectedId);
    if (!whole && !this.range.active && !e.target.closest('.blk[contenteditable="true"]')) return;
    e.preventDefault();
    if (!file && !text) return;
    if (whole) {
      // Over whole blocks: the pasted blocks take their place.
      const blocks = this.commandBlocks();
      const spot = makeBlock('paragraph', '');
      this.blocks.splice(this.indexOfBlock(blocks.at(-1).id) + 1, 0, spot);
      this.blocks = this.blocks.filter((block) => !blocks.includes(block));
      this.#clearMultiSelectState();
      this.selectedId = null;
      this.dropFocusAndRender();
      this.focusBlock(spot.id, 'start');
    } else if (this.range.active) this.range.replace('');
    const block = this.blockById(this.focusedId);
    const content = block && this.contentOf(block.id);
    if (!content) return;
    // Pasting an image file -> downscaled image block.
    if (file) {
      this.insertImageFromFile(file, block);
      return;
    }
    const { start, end } = this.#selection(content);
    if (end > start && PASTED_URL.test(text.trim()) && this.canFormat()) this.link(text.trim());
    // Inside code/raw: paste verbatim.
    else if (MULTILINE.has(block.type) || !text.includes('\n')) this.#insertText(content, block, text);
    else this.#pasteBlocks(block, start, end, text);
  }

  /** Several lines: read them as blocks, the way a note is opened. */
  #pasteBlocks(block, start, end, text) {
    const before = block.text.slice(0, start);
    const after = block.text.slice(end);
    const pasted = parse(text.replace(/\n+$/, ''));
    const [first] = pasted;
    const index = this.indexOfBlock(block.id);
    let caret = pasted.at(-1);
    if (!before && block.type === 'paragraph') this.blocks.splice(index, 1, ...pasted);
    else {
      block.text = before;
      if (first.type === 'paragraph') {
        block.text += first.text;
        if (pasted.length === 1) caret = block;
        pasted.shift();
      }
      this.blocks.splice(index + 1, 0, ...pasted);
    }
    const offset = caret.text.length;
    if (after) {
      if (this.hasPlainText(caret) && caret.type !== 'code') caret.text += after;
      else this.blocks.splice(this.indexOfBlock(caret.id) + 1, 0, makeBlock('paragraph', after));
    }
    this.dropFocusAndRender();
    this.focusBlock(caret.id, offset);
    this.snapshot();
  }

  // === drag reorder =======================================================

  // `dragging` is shared, because blocks move between the editors of one note.

  #onDragStart(e) {
    const handle = e.target.closest('.blk-handle');
    if (!handle) return;
    const block = this.blockById(this.ownRow(handle).dataset.id);
    this.syncFocused();
    const blocks = this.withFamily(this.selectedIds.has(block.id) ? this.commandBlocks() : [block]);
    dragging = { editor: this, blocks };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', closeBlocks(blocks));
    for (const { id } of blocks) this.rowOf(id)?.classList.add('blk-row--dragging');
  }

  /** Where a drag would land: { row, side } with side 'before', 'after' or 'beside'. */
  #dropSpot(e) {
    const { editor, blocks } = dragging;
    if (editor.root !== this.root) return null;
    if (blocks.some(({ id }) => editor.rowOf(id)?.contains(this.host))) return null; // into itself
    const row = this.ownRow(e.target) ?? this.host.lastElementChild;
    if (!row?.dataset.id || (editor === this && blocks.some(({ id }) => id === row.dataset.id))) return null;
    const rect = row.getBoundingClientRect();
    if (!this.parent && e.clientX > rect.right - Math.min(72, rect.width * 0.15)) return { row, side: 'beside' };
    return { row, side: e.clientY > rect.top + rect.height / 2 ? 'after' : 'before' };
  }

  #onDragOver(e) {
    if (!dragging) {
      // Allow an external image file to be dropped onto the canvas.
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
      return;
    }
    this.root.#clearDrop();
    const spot = this.#dropSpot(e);
    if (!spot) return;
    e.preventDefault();
    spot.row.classList.add(`blk-row--drop-${spot.side}`);
  }

  #onDrop(e) {
    if (!dragging) {
      // External image file drop -> image block near the drop target.
      const file = this.imageFileFrom(e.dataTransfer);
      if (file) {
        e.preventDefault();
        const row = this.ownRow(e.target);
        const block = (row && this.blockById(row.dataset.id)) || this.blocks[this.blocks.length - 1];
        this.insertImageFromFile(file, block);
      }
      return;
    }
    e.preventDefault();
    const spot = this.#dropSpot(e);
    const { editor, blocks } = dragging;
    this.#endDrag();
    if (spot) this.#dropBlocks(editor, blocks, this.blockById(spot.row.dataset.id), spot.side);
  }

  #dropBlocks(from, blocks, target, side) {
    const { root } = this;
    root.together(() => {
      const beside = side === 'beside';
      if (beside) {
        const holder = nestOf(target)?.kind === 'columns';
        const family = this.withFamily([target]).filter((block) => !blocks.includes(block));
        const inner = closeBlocks(blocks.map((block) => ({ ...block })));
        if (holder) target.text = nestOf(target).build([...nestOf(target).parts, inner]);
        else {
          const columns = makeBlock('raw', makeColumns([closeBlocks(family.map((block) => ({ ...block }))), inner]));
          this.blocks.splice(this.indexOfBlock(target.id), family.length, columns);
        }
      }
      if (from === this) this.blocks = this.blocks.filter((block) => !blocks.includes(block));
      else from.#remove(blocks);
      if (!beside) {
        const last = side === 'after' ? this.withFamily([target]).at(-1) : target;
        const level = LIST_TYPES.has(target.type) ? target.meta?.indent || 0 : 0;
        const shift = level - (blocks[0].meta?.indent || 0);
        for (const block of blocks)
          if (LIST_TYPES.has(block.type))
            block.meta = {
              ...block.meta,
              indent: Math.max(0, Math.min(MAX_INDENT, (block.meta?.indent || 0) + shift)),
            };
        this.blocks.splice(this.indexOfBlock(last.id) + (side === 'after' ? 1 : 0), 0, ...blocks);
      }
      this.snapshot();
      root.dropFocusAndRender();
    });
  }

  #endDrag() {
    dragging = null;
    this.root.#clearDrop();
    for (const row of this.root.host.querySelectorAll('.blk-row--dragging')) row.classList.remove('blk-row--dragging');
  }

  #clearDrop() {
    for (const side of ['before', 'after', 'beside'])
      for (const row of this.host.querySelectorAll(`.blk-row--drop-${side}`))
        row.classList.remove(`blk-row--drop-${side}`);
  }

  // === multi-block selection ==============================================

  #selectRangeTo(id) {
    this.syncFocused(); // don't lose the focused block's buffered text
    const held = [...this.nests].find(([, { kids }]) => kids.some((kid) => kid.isEditing()))?.[0];
    const anchor = this._selectAnchor || this.focusedId || this.selectedId || this.titleId || held || id;
    const a = this.indexOfBlock(anchor);
    const b = this.indexOfBlock(id);
    if (a < 0 || b < 0) return;
    this._selectAnchor = anchor;
    this._selectHead = id;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    this.selectedIds = new Set(this.blocks.slice(lo, hi + 1).map((x) => x.id));
    this.#showSelected(); // so Backspace, Delete, Copy, Cut and Escape reach #onKeydown
  }

  #multiSelectKeydown(e) {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      this.#deleteSelected();
      return true;
    }
    if (mod && (key === 'c' || key === 'x')) {
      e.preventDefault();
      this.#copySelected();
      if (key === 'x') this.#deleteSelected();
      return true;
    }
    if (command(e) && key === 'a') {
      e.preventDefault();
      this.selectAllBlocks();
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.clearMultiSelect();
      return true;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.indentBlocks(this.commandBlocks(), e.shiftKey ? -1 : 1);
      return true;
    }
    if (mod || e.altKey || e.key === 'Shift') return false; // let modifiers pass
    if (e.key.startsWith('Arrow') || e.key === 'Enter') {
      e.preventDefault();
      const back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (e.shiftKey && e.key !== 'Enter') {
        // The far end moves; the block the selection started from stays.
        const head = this.indexOfBlock(this._selectHead ?? this._selectAnchor) + (back ? -1 : 1);
        if (head >= 0 && head < this.blocks.length) this.#selectRangeTo(this.blocks[head].id);
        return true;
      }
      const blocks = this.commandBlocks();
      const target = back || e.key === 'Enter' ? blocks[0] : blocks.at(-1);
      this.clearMultiSelect();
      this.focusBlock(target.id, back ? 'start' : 'end');
      return true;
    }
    if (e.key.length !== 1) return false;
    // Typing takes the place of the selected blocks.
    e.preventDefault();
    const at = this.indexOfBlock(this.commandBlocks()[0].id);
    const typed = makeBlock('paragraph', e.key);
    this.blocks = this.blocks.filter((block) => !this.selectedIds.has(block.id));
    this.blocks.splice(at, 0, typed);
    this.#clearMultiSelectState();
    this.dropFocusAndRender();
    this.focusBlock(typed.id, 'end');
    this.snapshot();
    return true;
  }

  #copySelected() {
    const blocks = this.commandBlocks().map((block) => {
      const { blockId: _blockId, ...meta } = block.meta ?? {};
      return { ...block, meta };
    });
    const markdown = serialize(blocks);
    if (!markdown || !navigator.clipboard) return;
    const plain = () => navigator.clipboard.writeText?.(markdown).catch(() => {});
    if (!window.ClipboardItem || !navigator.clipboard.write) return void plain();
    const as = (type, text) => ({ [type]: new Blob([text], { type }) });
    navigator.clipboard
      .write([
        new ClipboardItem({
          ...as('text/plain', markdown),
          ...as('text/html', renderMarkdown(markdown, this.#renderOptions())),
        }),
      ])
      .catch(plain);
  }

  #deleteSelected() {
    if (!this.selectedIds.size) return;
    const indices = [...this.selectedIds].map((id) => this.indexOfBlock(id)).filter((i) => i >= 0);
    const firstIdx = Math.min(...indices);
    this.blocks = this.blocks.filter((b) => !this.selectedIds.has(b.id));
    if (this.blocks.length === 0) this.blocks.push(makeBlock('paragraph', ''));
    this.#clearMultiSelectState();
    this.focusedId = null;
    this.#render();
    const target = this.blocks[Math.min(firstIdx, this.blocks.length - 1)];
    if (target && !NONTEXT.has(target.type)) this.focusBlock(target.id, 'start');
    this.snapshot();
    this.onChange();
  }

  #clearMultiSelectState() {
    this.selectedIds = new Set();
    this._selectAnchor = null;
    this._selectHead = null;
  }

  clearMultiSelect() {
    if (!this.selectedIds.size && !this._selectAnchor) return;
    this.#clearMultiSelectState();
    this.#markRows();
  }

  // === undo / redo ========================================================

  // snapshot is called AFTER a mutation is applied, so it records the
  // PRE-mutation state (this.baseline) onto the undo stack, then advances the
  // baseline to the new current state. This keeps the undo stack holding states
  // the user was in *before* each edit (first Ctrl+Z actually reverts).
  snapshot(coalesce = false) {
    this.sourceDirty = true;
    if (this.parent) return this.parent.nestChanged(this, coalesce);
    if (this.holding) return;
    const now = Date.now();
    if (coalesce && now - this.lastSnapshotAt < 500 && this.undoStack.length) {
      // fold rapid typing: advance the baseline but add no new undo step
      this.lastSnapshotAt = now;
      this.baseline = this.#clone(this.blocks);
    } else {
      this.lastSnapshotAt = now;
      this.undoStack.push(this.baseline);
      this.baseline = this.#clone(this.blocks);
      if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
      this.redoStack = [];
    }
    // Every recorded change schedules autosave. Centralizing here guarantees no
    // structural edit (Enter/Backspace/Delete/Tab/shortcut) is left unsaved.
    this.onChange();
  }

  #undo() {
    if (!this.undoStack.length) return;
    this.syncFocused();
    const prev = this.undoStack.pop();
    this.redoStack.push(this.#clone(this.blocks));
    this.#restore(prev);
  }

  /** Show an earlier or later state, with the caret where it differs from this one. */
  #restore(blocks) {
    const before = this.blocks;
    this.range.end();
    this.blocks = blocks;
    this.sourceDirty = true;
    this.baseline = this.#clone(blocks);
    this.focusedId = null;
    this.selectedId = null;
    this.#clearMultiSelectState(); // else a stale selection pins isEditing() true forever
    this.#render();
    this.#focusChange(before);
    this.onChange();
  }

  /** The caret where these blocks differ from what they were, however deep that is. */
  #focusChange(before) {
    const { blocks } = this;
    const at = blocks.findIndex((block, i) => before[i]?.text !== block.text || before[i].type !== block.type);
    const target = blocks[at < 0 ? blocks.length - 1 : at];
    if (!target || NONTEXT.has(target.type) || target.type === 'table') return;
    const was = before.find((block) => block.id === target.id) ?? (this.parent ? before[at] : null);
    const inside = this.nests.get(target.id);
    if (inside) {
      const parts = (was && nestOf(was)?.parts) ?? [];
      const kid = inside.kids.find((_, i) => parts[i] !== inside.nest.parts[i]);
      if (kid) kid.#focusChange(openBlocks(parts[inside.kids.indexOf(kid)] ?? '', { inside: true }).blocks);
      else this.focusBlock(target.id, 'start');
      return;
    }
    const old = was?.text ?? '';
    let same = 0; // characters after the change
    while (same < Math.min(old.length, target.text.length) && old.at(-1 - same) === target.text.at(-1 - same))
      same += 1;
    this.focusBlock(target.id, target.text.length - same);
  }

  #redo() {
    if (!this.redoStack.length) return;
    const next = this.redoStack.pop();
    this.undoStack.push(this.#clone(this.blocks));
    this.#restore(next);
  }

  #clone(blocks) {
    return blocks.map((b) => ({ id: b.id, type: b.type, text: b.text, meta: { ...b.meta }, origin: b.origin }));
  }
}
