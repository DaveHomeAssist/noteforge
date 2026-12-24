// The bar that appears over selected text: formatting, a link, and Turn into.
// Loaded the first time something is selected. The editor keeps the focus and the
// selection; the bar only calls its commands.

import './block-toolbar.css';
import { icon } from '../ui/icons.js';
import { moveMenuFocus } from '../ui/menu-nav.js';

const MAC = /Mac|iP(?:hone|ad|od)/.test(navigator.platform);
const keys = (text) =>
  (MAC ? text.replace('Mod', '⌘').replace('Shift', '⇧') : text.replace('Mod', 'Ctrl')).replaceAll('+', MAC ? '' : '+');
const FORMATS = [
  { id: 'strong', icon: 'bold', label: 'Bold', keys: 'Mod+B' },
  { id: 'em', icon: 'italic', label: 'Italic', keys: 'Mod+I' },
  { id: 'u', icon: 'underline', label: 'Underline', keys: 'Mod+U' },
  { id: 'del', icon: 'strikethrough', label: 'Strikethrough', keys: 'Mod+Shift+S' },
  { id: 'code', icon: 'code', label: 'Code', keys: 'Mod+E' },
  { id: 'mark', icon: 'highlighter', label: 'Highlight', keys: 'Mod+Shift+H' },
];

export class BlockToolbar {
  constructor(editor) {
    this.editor = editor;
    this.el = document.createElement('div');
    this.el.className = 'blk-toolbar';
    this.el.setAttribute('role', 'toolbar');
    this.el.setAttribute('aria-label', 'Format selection');
    this.el.hidden = true;
    this.el.innerHTML = `${FORMATS.map(
      (f) =>
        `<button type="button" data-format="${f.id}" aria-pressed="false" aria-label="${f.label}" title="${f.label} (${keys(f.keys)})" tabindex="-1">${icon(f.icon)}</button>`,
    ).join(
      '',
    )}<button type="button" data-link aria-label="Link" title="Link (${keys('Mod+Shift+K')})" tabindex="-1">${icon('link')}</button><button type="button" data-more aria-label="Block actions" title="Block actions (${keys('Mod+/')})" tabindex="-1">${icon('ellipsis')}</button>
      <form class="blk-toolbar__link" hidden><input type="text" inputmode="url" aria-label="Link address" placeholder="Paste or type an address" /><button type="submit">Add</button></form>`;
    document.body.append(this.el);
    this.form = this.el.querySelector('form');
    this.input = this.el.querySelector('input');
    // The buttons must not take the focus, or the selection would be gone.
    this.el.addEventListener('mousedown', (event) => {
      if (!event.target.closest('form')) event.preventDefault();
    });
    this.el.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (button?.dataset.format) editor.format(button.dataset.format);
      else if (button && 'link' in button.dataset) this.#askLink();
      else if (button && 'more' in button.dataset) editor.openActions();
    });
    this.el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.#restore();
      } else if (!event.target.closest('form')) {
        const back = { ArrowLeft: 'ArrowUp', ArrowRight: 'ArrowDown' }[event.key];
        moveMenuFocus(back ? { key: back, preventDefault: () => event.preventDefault() } : event, this.#buttons());
      }
    });
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      const href = this.input.value.trim();
      this.#restore();
      if (href) (this.done ?? ((address) => editor.link(address)))(href);
      this.done = null;
    });
    this.onScroll = () => !this.el.hidden && this.#place();
    window.addEventListener('scroll', this.onScroll, true);
    window.addEventListener('resize', this.onScroll);
  }

  #buttons = () => [...this.el.querySelectorAll(':scope > button')];

  destroy() {
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('resize', this.onScroll);
    this.el.remove();
  }

  /** True while the bar itself has the focus: typing an address, or moving with arrows. */
  busy() {
    return this.el.contains(document.activeElement);
  }

  show({ link = false, done = null } = {}) {
    if (this.busy()) return;
    this.done = done;
    const marks = this.editor.activeMarks();
    for (const button of this.el.querySelectorAll('[data-format]'))
      button.setAttribute('aria-pressed', String(marks.includes(button.dataset.format)));
    this.el.hidden = false;
    this.#place();
    if (link) this.#askLink();
  }

  hide() {
    this.el.hidden = true;
    this.form.hidden = true;
  }

  /** Move into the bar from the keyboard. */
  focus() {
    this.#hold();
    this.#buttons()[0].focus();
  }

  /** Remember the selection while the bar has the focus. */
  #hold() {
    this.kept = this.editor.holdSelection();
  }

  #restore() {
    this.form.hidden = true;
    this.kept?.();
    this.kept = null;
  }

  #askLink() {
    this.#hold();
    this.form.hidden = false;
    this.input.value = '';
    this.#place();
    this.input.focus();
  }

  /** Above the selection, or below it where the top or a touch menu is in the way. */
  #place() {
    const rect = this.editor.selectionRect();
    if (!rect) return this.busy() ? undefined : this.hide();
    const { offsetWidth: width, offsetHeight: height } = this.el;
    const above = rect.top - height - 8;
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const top = above < 8 || touch ? Math.min(rect.bottom + (touch ? 28 : 8), window.innerHeight - height - 8) : above;
    this.el.style.top = `${Math.round(top)}px`;
    this.el.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)))}px`;
  }
}
