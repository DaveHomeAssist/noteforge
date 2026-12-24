import { blockSupportsId } from '../utils/block-links.js';
import { renderMarkdown } from '../utils/markdown.js';
import { icon } from '../ui/icons.js';

const element = (tag, className) => {
  const node = document.createElement(tag);
  node.className = className;
  return node;
};

const extras = () => import('./block-extras.js');
const EMBED = /^!\[\[([^\]|#]+)#\^([\w-]+)\]\]$/;

const sideButton = (name, label, text = '') => {
  const button = element('button', 'blk-side');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(name) + text;
  return button;
};

async function copy(text, editor, what) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(text);
    editor.onStatus(`Copied ${what} ${text}.`);
  } catch {
    editor.onStatus(`Could not copy automatically. Copy this ${what}: ${text}`);
  }
}

/** The formula is drawn beside its source; the source shows while it is edited. */
function decorateMath(row, block, editor) {
  const content = row.querySelector(':scope > .blk');
  const shown = element('div', 'blk-math');
  shown.contentEditable = 'false';
  const draw = () => {
    const source = content.textContent.trim();
    shown.innerHTML = source
      ? renderMarkdown(`\`\`\`math\n${source.replace(/^```/gm, '')}\n\`\`\``)
      : '<span class="muted">Type a formula, like \\frac{a}{b}</span>';
  };
  draw();
  new MutationObserver(draw).observe(content, { childList: true, characterData: true, subtree: true });
  shown.addEventListener('mousedown', (event) => {
    if (event.shiftKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    editor.focusBlock(block.id, 'end');
  });
  row.classList.add('blk-row--math');
  content.after(shown);
}

export function createBlockEditorPhase5Enhancer() {
  return {
    /** What the block menu offers beyond the editor's own commands. */
    blockActions(blocks, editor) {
      if (editor.parent || !editor.noteId) return [];
      const [block] = blocks;
      const linked = blocks.filter(blockSupportsId);
      const ids = () => linked.map((entry) => editor.assignBlockId(entry));
      const links = (mark) =>
        ids()
          .map((id) => `${mark}[[${editor.noteTitle}#^${id}]]`)
          .join('\n\n');
      return [
        linked.length && {
          id: 'copy-link',
          icon: 'link-2',
          label: linked.length > 1 ? 'Copy links' : 'Copy link',
          run: () => copy(links(''), editor, 'block link'),
        },
        linked.length && {
          id: 'copy-synced',
          icon: 'refresh-cw',
          label: 'Copy as synced block',
          run: () => copy(links('!'), editor, 'synced block'),
        },
        blocks.length === 1 &&
          linked.length && {
            id: 'comment',
            icon: 'message-square',
            label: 'Comment',
            run: () => extras().then((m) => m.showComments(editor, block)),
          },
        editor.opts.changeNote && {
          id: 'move-to',
          icon: 'folder-input',
          label: 'Move to note…',
          run: () => extras().then((m) => m.moveToNote(editor, blocks)),
        },
      ];
    },

    newBookmark: (block, editor) => void extras().then((m) => m.makeBookmark(editor, block)),
    comment(editor) {
      const [block] = editor.commandBlocks();
      if (editor.parent || !blockSupportsId(block)) return false;
      editor.syncFocused();
      void extras().then((m) => m.showComments(editor, block));
      return true;
    },

    /** Comments whose block is gone stay reachable below the note. */
    append(host, editor) {
      if (editor.parent) return;
      const ids = new Set(editor.blocks.map((block) => block.meta?.blockId).filter(Boolean));
      const lost = editor.comments.filter((comment) => !ids.has(comment.block)).length;
      if (!lost) return;
      const button = sideButton('message-square', 'Show comments whose block was deleted', `${lost} without a block`);
      button.classList.add('blk-side--lost');
      button.addEventListener('click', () => extras().then((m) => m.showComments(editor, null, button)));
      host.append(button);
    },

    prepend(host, editor) {
      if (editor.parent || !editor.frontmatter) return;
      const details = element('details', 'blk-frontmatter');
      const summary = element('summary', 'blk-frontmatter__summary');
      summary.textContent = 'YAML frontmatter source';
      const label = element('label', 'blk-frontmatter__label');
      label.textContent = 'Raw YAML frontmatter';
      const textarea = element('textarea', 'blk-frontmatter__source');
      textarea.value = editor.frontmatter.raw;
      textarea.spellcheck = false;
      textarea.setAttribute('aria-label', 'Raw YAML frontmatter');
      textarea.addEventListener('input', () => editor.setFrontmatterRaw(textarea.value));
      label.appendChild(textarea);
      details.append(summary, label);
      host.appendChild(details);
    },

    /** Create a collection inside this note and leave a link to it where the slash was. */
    newCollection(block, editor) {
      const index = editor.blocks.indexOf(block);
      void import('../app/collections.js').then(async (m) => {
        const note = await m.newCollection({ parentId: editor.noteId, open: false });
        if (!note) return;
        m.liveEditor(editor).setBlock(
          block,
          { text: [block.text.trim(), `[[${note.title}]]`].filter(Boolean).join(' ') },
          index,
        );
        await m.openCollections(note.id);
      });
    },

    /** An Edit button beside what a click opens instead: a bookmark or a synced block. */
    offerEdit(row, block, editor) {
      row.querySelector(':scope > .blk-side--edit')?.remove();
      const content = row.querySelector(':scope > .blk');
      const embed = !editor.parent && block.type === 'paragraph' && EMBED.exec(block.text);
      if (!embed && !content?.querySelector(':scope > a.bookmark')) return;
      const edit = sideButton('pencil', embed ? 'Edit synced block' : 'Edit bookmark', 'Edit');
      edit.classList.add('blk-side--edit');
      edit.addEventListener('click', () => {
        if (!embed) return editor.focusBlock(block.id, 'end');
        void extras().then((m) => m.editSynced(editor, row, { target: embed[1], id: embed[2] }));
      });
      content.after(edit);
    },

    decorateRow(row, block, editor) {
      if (block.type === 'code' && block.meta?.lang === 'nf-chart') {
        const host = element('div', 'nf-chart');
        host.contentEditable = 'false';
        row.classList.add('blk-row--chart');
        row.append(host);
        void import('../app/collections.js').then((m) => m.showChart(host, row, block, editor));
        return;
      }
      if (block.type === 'code' && block.meta?.lang === 'math') return decorateMath(row, block, editor);
      this.offerEdit(row, block, editor);
      if (!blockSupportsId(block) || editor.parent) return;
      const count = block.meta?.blockId && editor.comments.filter((c) => c.block === block.meta.blockId).length;
      if (count) {
        const label = `${count} comment${count === 1 ? '' : 's'}`;
        const badge = sideButton('message-square', label, String(count));
        badge.addEventListener('click', () => extras().then((m) => m.showComments(editor, block, badge)));
        row.append(badge);
      }
      const button = element('button', 'blk-copy-link');
      button.type = 'button';
      button.title = 'Copy block link';
      button.setAttribute('aria-label', 'Copy block link');
      button.innerHTML = icon('link-2');
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await copy(`[[${editor.noteTitle}#^${editor.assignBlockId(block)}]]`, editor, 'block link');
        editor.host.querySelector(`.blk-row[data-id="${block.id}"] .blk-copy-link`)?.focus();
      });
      row.querySelector('.blk-gutter')?.appendChild(button);
    },
  };
}
