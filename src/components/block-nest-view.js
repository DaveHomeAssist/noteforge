// How a block that holds other blocks looks: the callout's box and type, the
// toggle's arrow and title, the columns. The insides are editors of their own, which
// the block editor makes through `open(host, part)`.

import { CALLOUT_KINDS } from '../utils/block-nest.js';
import { icon } from '../ui/icons.js';

const CALLOUTS = {
  note: { icon: 'info', label: 'Note' },
  tip: { icon: 'lightbulb', label: 'Tip' },
  info: { icon: 'info', label: 'Info' },
  important: { icon: 'circle-alert', label: 'Important' },
  warning: { icon: 'triangle-alert', label: 'Warning' },
  caution: { icon: 'octagon-alert', label: 'Caution' },
};

const el = (tag, className) => {
  const node = document.createElement(tag);
  node.className = className;
  return node;
};

function callout(editor, block, { callout: kind }) {
  const box = el('div', 'blk-callout');
  const head = el('div', 'blk-callout__head');
  head.innerHTML = `${icon(CALLOUTS[kind].icon, { className: 'blk-callout__icon' })}<select class="blk-callout__kind" aria-label="Callout type" tabindex="-1">${CALLOUT_KINDS.map(
    (name) => `<option value="${name}"${name === kind ? ' selected' : ''}>${CALLOUTS[name].label}</option>`,
  ).join('')}</select>`;
  head
    .querySelector('select')
    .addEventListener('change', (event) => editor.changeNest(block, { callout: event.target.value }));
  box.append(head);
  return box;
}

function toggle(editor, block, nest, isOpen) {
  const box = el('div', 'blk-toggle');
  box.classList.toggle('is-open', isOpen);
  const arrow = el('button', 'blk-toggle__arrow');
  arrow.type = 'button';
  arrow.setAttribute('aria-expanded', String(isOpen));
  const named = (title) => arrow.setAttribute('aria-label', `${isOpen ? 'Close' : 'Open'} ${title || 'toggle'}`);
  named(nest.title);
  arrow.innerHTML = icon('chevron-right');
  arrow.addEventListener('click', () => {
    editor.setOpen(block, !isOpen);
    editor.rowOf(block.id)?.querySelector('.blk-toggle__arrow')?.focus();
  });
  const title = el('div', 'blk-toggle__title');
  title.textContent = nest.title;
  title.setAttribute('role', 'textbox');
  title.setAttribute('aria-label', 'Toggle title');
  title.contentEditable = 'true';
  title.addEventListener('focusin', () => {
    editor.titleId = block.id;
  });
  title.addEventListener('focusout', () => {
    if (editor.titleId === block.id) editor.titleId = null;
  });
  title.addEventListener('beforeinput', (event) => {
    // One line of plain text.
    if (/^(?:format|insertParagraph|insertLineBreak)/.test(event.inputType)) event.preventDefault();
  });
  title.addEventListener('paste', (event) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain').replace(/\s+/g, ' ');
    document.execCommand('insertText', false, text);
  });
  title.addEventListener('input', () => {
    editor.changeNest(block, { title: title.textContent }, /*coalesce*/ true);
    named(title.textContent.trim());
  });
  title.addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(title);
    range.setEnd(sel.focusNode, sel.focusOffset);
    const at = range.toString().length;
    const start = sel.isCollapsed && at === 0;
    const end = sel.isCollapsed && at === title.textContent.length;
    const inside = () => editor.nests.get(block.id)?.kids[0];
    const down = () => (inside() ? inside().focusEdge('start') : editor.focusBeside(block, 1));
    const act = {
      Enter: () => {
        if (!inside()) editor.setOpen(block, true);
        inside().focusEdge('start');
      },
      ArrowDown: down,
      ArrowRight: end && down,
      ArrowUp: () => editor.focusBeside(block, -1),
      ArrowLeft: start && (() => editor.focusBeside(block, -1)),
      Backspace: start && (() => editor.unwrap(block)),
      Tab: () => editor.nestUnder([block]),
    }[event.key];
    if (!act) return;
    event.preventDefault();
    event.stopPropagation();
    act();
  });
  box.append(arrow, title);
  return box;
}

/** Draw `block` into `content`; returns the editors of its insides. */
export function fillNest(editor, block, content, nest, open) {
  const { kind } = nest;
  const box =
    kind === 'callout'
      ? callout(editor, block, nest)
      : kind === 'toggle'
        ? toggle(editor, block, nest, editor.isOpen(block))
        : el('div', kind === 'columns' ? 'blk-columns' : 'blk-inside');
  content.classList.toggle('blk--callout', kind === 'callout');
  if (kind === 'callout') content.classList.add(`blk--callout-${nest.callout}`);
  content.replaceChildren(box);
  if (kind === 'toggle' && !editor.isOpen(block)) return [];
  return nest.parts.map((_, part) => {
    const host = el('div', kind === 'callout' ? 'blk-nest blk-callout__body' : 'blk-nest');
    box.append(host);
    return open(host, part);
  });
}
