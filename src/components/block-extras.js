// What a block can do beyond its text: move to another note, be shown in several
// notes at once, carry comments, or be a bookmark. Loaded on first use; the block
// editor only knows the small hooks in block-editor-phase5.js.

import { BlockEditor } from './block-editor.js';
import { blockToMarkdown, replaceBlock, resolveBlockId } from '../utils/block-links.js';
import { splitComments, writeComments } from '../utils/block-comments.js';
import { closeBlocks } from '../utils/block-source.js';
import { escapeHtml, normalizeTitle } from '../utils/helpers.js';
import { icon } from '../ui/icons.js';

const el = (tag, className) => {
  const node = document.createElement(tag);
  node.className = className;
  return node;
};

/** A small dialog beside `anchor()` that closes on Escape or a press outside. */
function popover(editor, anchor, label, onClose = () => {}) {
  const box = el('div', 'blk-popover');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', label);
  document.body.append(box);
  editor.root.busy += 1;
  const place = () => {
    const rect = anchor().getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.offsetWidth - 8));
    const below = rect.bottom + 6;
    const top = below + box.offsetHeight > window.innerHeight - 8 ? rect.top - box.offsetHeight - 6 : below;
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(Math.max(8, top))}px`;
  };
  const outside = (event) => {
    if (!box.contains(event.target)) close();
  };
  function close() {
    if (!box.isConnected) return;
    document.removeEventListener('pointerdown', outside, true);
    box.remove();
    editor.root.busy -= 1;
    onClose();
  }
  document.addEventListener('pointerdown', outside, true);
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  return { box, place, close };
}

// Asked for each time, because a redraw replaces the row.
const rowOf = (editor, block) => () => editor.rowOf(block.id) ?? editor.host;

// === move to another note ====================================================

/** Ask for a note by name. `choose` gets its title. */
function chooseNote(editor, anchor, label, choose) {
  const { box, place, close } = popover(editor, anchor, label);
  const own = normalizeTitle(editor.noteTitle);
  const titles = editor.getTitles().filter((title) => normalizeTitle(title) !== own);
  box.innerHTML = `<input type="text" role="combobox" aria-expanded="true" aria-controls="blk-choose" aria-label="${label}" placeholder="Find a note" /><div id="blk-choose" role="listbox" aria-label="Notes"></div>`;
  const input = box.querySelector('input');
  const list = box.querySelector('[role="listbox"]');
  let active = 0;
  const draw = () => {
    const query = input.value.trim().toLowerCase();
    const found = titles.filter((title) => title.toLowerCase().includes(query)).slice(0, 8);
    active = Math.max(0, Math.min(active, found.length - 1));
    list.innerHTML = found.length
      ? found
          .map(
            (title, i) =>
              `<button type="button" role="option" id="blk-choose-${i}" tabindex="-1" aria-selected="${i === active}">${escapeHtml(title)}</button>`,
          )
          .join('')
      : '<p class="muted">No note with that name</p>';
    if (found.length) input.setAttribute('aria-activedescendant', `blk-choose-${active}`);
    else input.removeAttribute('aria-activedescendant');
    place();
  };
  const pick = () => {
    const title = list.querySelectorAll('[role="option"]')[active]?.textContent;
    if (!title) return;
    close();
    choose(title);
  };
  input.addEventListener('input', () => {
    active = 0;
    draw();
  });
  input.addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      active += step;
      draw();
    } else if (event.key === 'Enter') pick();
    else return;
    event.preventDefault();
  });
  list.addEventListener('click', (event) => {
    const option = event.target.closest('[role="option"]');
    if (!option) return;
    active = [...list.children].indexOf(option);
    pick();
  });
  draw();
  input.focus();
}

/** Put blocks at the end of another note and take them out of this one. */
export function moveToNote(editor, blocks) {
  chooseNote(editor, rowOf(editor, blocks[0]), 'Move to note', (title) => {
    // A change elsewhere can make the pane draw itself again; not while this is under way.
    editor.root.busy += 1;
    try {
      move(editor, blocks, title);
    } finally {
      editor.root.busy -= 1;
    }
  });
}

function move(editor, blocks, title) {
  const list = editor.withFamily(blocks);
  const target = editor.resolveNote(title);
  const moved = closeBlocks(list.map((block) => ({ ...block })));
  const ids = new Set(list.map((block) => block.meta?.blockId).filter(Boolean));
  const along = editor.comments.filter((comment) => ids.has(comment.block));
  // The other note first: if that fails, nothing is lost here.
  const done =
    target &&
    editor.opts.changeNote?.(target.id, (content) => {
      const { body, comments } = splitComments(content);
      return `${body.trimEnd()}${body.trim() ? '\n\n' : ''}${moved}${along.length ? comments.trimEnd() + writeComments(along) : comments}`;
    });
  if (!done) return editor.onStatus('The blocks could not be moved, so they stay here.');
  if (along.length) editor.comments = editor.comments.filter((comment) => !ids.has(comment.block));
  editor.removeBlocks(list);
  editor.onStatus(`Moved ${list.length === 1 ? 'the block' : `${list.length} blocks`} to ${title}.`);
}

// === synced blocks ============================================================

/** Edit the original of an embedded block right where it is shown. */
export function editSynced(editor, row, link) {
  const note = editor.resolveNote(link.target);
  const own = note?.id === editor.noteId;
  if (own) editor.root.syncFocused();
  const content = own ? editor.root.serialize() : note?.content;
  const found = note && resolveBlockId(content, link.id);
  if (found?.status !== 'resolved') return editor.onStatus('The original of this block was not found.');
  const before = blockToMarkdown(found.block, { includeBlockId: false });
  const shown = row.querySelector(':scope > .blk');
  const host = el('div', 'blk-nest blk-synced');
  shown.hidden = true;
  shown.after(host);
  editor.root.busy += 1;
  const inner = new BlockEditor(host, {
    ...editor.opts,
    enhancer: null,
    history: null,
    initialMarkdown: before,
    single: true,
    onChange: null,
  });
  let open = true;
  const finish = (save) => {
    if (!open) return;
    open = false;
    const after = inner.serialize();
    inner.destroy();
    host.remove();
    shown.hidden = false;
    if (save && after !== before) keep(after);
    editor.root.busy -= 1;
  };
  const keep = (after) => {
    const change = (source) => replaceBlock(source, link.id, after);
    const saved = own
      ? editor.root.replaceSource(change(editor.root.serialize()))
      : editor.opts.changeNote?.(note.id, change);
    if (!saved) return editor.onStatus('The original of this block could not be changed.');
    editor.onStatus(`Changed in ${note.title} and everywhere it is shown.`);
    editor.redrawEmbeds();
  };
  host.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (host.contains(next) || inner.isBusyWith(next)) return;
    // Wait: a redraw inside takes the focus away for a moment.
    setTimeout(() => {
      if (!host.contains(document.activeElement) && !inner.isBusyWith(document.activeElement)) finish(true);
    });
  });
  // Before the inner editor, where Escape selects the block. An open menu closes first.
  host.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || inner.menu) return;
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    },
    true,
  );
  inner.focusEdge('end');
}

// === comments =================================================================

const when = (at) =>
  new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The comments of a block, or for no block those whose block is gone. */
export function showComments(editor, block, anchor) {
  const known = () => new Set(editor.blocks.map((other) => other.meta?.blockId).filter(Boolean));
  const mine = ({ block: id }) => (block ? id === block.meta?.blockId : !known().has(id));
  const { box, place, close } = popover(
    editor,
    block ? rowOf(editor, block) : () => (anchor.isConnected ? anchor : editor.host),
    'Comments',
    () => {
      if (block && editor.blocks.includes(block)) editor.focusBlock(block.id, 'end');
    },
  );
  const draw = () => {
    const list = editor.comments.map((comment, i) => ({ ...comment, i })).filter(mine);
    box.innerHTML = `${list
      .map(
        ({ at, text, i }) =>
          `<article class="blk-comment"><header><time datetime="${at}">${escapeHtml(when(at))}</time><button type="button" data-remove="${i}" aria-label="Delete comment" title="Delete comment">${icon('trash-2')}</button></header><p>${escapeHtml(text)}</p></article>`,
      )
      .join('')}${
      block
        ? '<form><textarea rows="2" aria-label="New comment" placeholder="Add a comment"></textarea><button type="submit">Comment</button></form>'
        : ''
    }`;
    place();
    (box.querySelector('textarea') ?? box.querySelector('button'))?.focus();
  };
  const keep = (list) => {
    editor.comments = list;
    editor.redrawComments();
  };
  const add = () => {
    const text = box.querySelector('textarea').value.trim();
    if (!text) return;
    const id = editor.assignBlockId(block);
    keep([...editor.comments, { block: id, at: `${new Date().toISOString().slice(0, 19)}Z`, text }]);
    draw();
  };
  box.addEventListener('submit', (event) => {
    event.preventDefault();
    add();
  });
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    add();
  });
  box.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    keep(editor.comments.filter((_, i) => i !== Number(button.dataset.remove)));
    if (block || editor.comments.some(mine)) draw();
    else close();
  });
  draw();
}

// === bookmarks ================================================================

/** Make a block a bookmark: of the address it holds, or of one that is asked for. */
export function makeBookmark(editor, block) {
  const make = (typed) => {
    let url;
    try {
      url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    } catch {
      url = null;
    }
    if (!url || !/^https?:$/.test(url.protocol)) return editor.onStatus('A bookmark needs a web address.');
    const href = url.href.replace(/[()]/g, (char) => (char === '(' ? '%28' : '%29'));
    const old = /^\[([^\]]+)\]\(/.exec(block.text.trim())?.[1];
    const title = old ?? `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}`.replace(/[[\]\\]/g, '');
    editor.setBlock(block, { type: 'paragraph', meta: {}, text: `[${title}](${href} "bookmark")` });
    // The name is selected, to type a better one.
    editor.focusBlock(block.id, 1);
    editor.selectIn(block.id, 1, 1 + title.length);
  };
  const held = /^(?:\[[^\]]*\]\((\S+?)(?: "[^"]*")?\)|<?(https?:\/\/[^\s>]+)>?)$/.exec(block.text.trim());
  if (held) make(held[1] ?? held[2]);
  else void editor.askAddress(make);
}
