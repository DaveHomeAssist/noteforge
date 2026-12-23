// Sidebar list: search box, sort control, tag-filter chips, and the note tree.
// With no free-text query and no tag filter, notes render as a collapsible
// parent/child outline (drag to re-nest, ＋ to add a child). While searching or
// tag-filtering, results are a flat, relevance-ranked list.

import { escapeHtml, truncate, formatDate } from '../utils/helpers.js';
import { parseQuery, noteMatchesFilters, scoreNote } from '../utils/search-query.js';
import { fuzzyHighlight } from '../utils/fuzzy.js';
import { splitFrontmatterSource } from '../utils/frontmatter-boundary.js';
import { buildForest, flattenForest, manualOrder } from '../utils/tree.js';
import { createSelection, toggleSelection, pruneSelection } from '../utils/selection.js';
import { icon } from '../ui/icons.js';

const SORT_MODES = ['updated', 'created', 'title', 'manual'];
const ROW_STRIDE = 72; // px per row — MUST equal the fixed .note-item height in styles.css
const VIRTUALIZE_THRESHOLD = 80; // below this many rows, just render them all
const OVERSCAN = 6; // rows rendered beyond the viewport on each side

export class NoteList {
  /**
   * @param {{ list:HTMLElement, tags:HTMLElement, count:HTMLElement, search:HTMLInputElement, sort?:HTMLSelectElement, select?:HTMLButtonElement }} els
   * @param {import('../core/database.js').Database} db
   * @param {{ onOpen:(id:string)=>void, onTogglePin:(id:string)=>void,
   *           onOpenArchived?:(id:string)=>void, onReparent?:(id:string, parentId:string|null)=>void,
   *           onPlace?:(id:string, parentId:string|null, ids:string[], seed:boolean)=>void,
   *           onNewChild?:(parentId:string)=>void, onSelectionChange?:(ids:string[])=>void }} handlers
   * @param {import('../core/window-state.js').WindowState} windowState
   */
  constructor(els, db, handlers, windowState) {
    this.els = els;
    this.db = db;
    this.windowState = windowState;
    this.onOpen = handlers.onOpen;
    this.onOpenArchived = handlers.onOpenArchived || handlers.onOpen;
    this.onTogglePin = handlers.onTogglePin;
    this.onReparent = handlers.onReparent;
    this.onPlace = handlers.onPlace;
    this.onNewChild = handlers.onNewChild;
    this.onSelectionChange = handlers.onSelectionChange || (() => {});
    this.query = '';
    this.activeTag = null;
    this.activeId = null;
    this.dragId = null;
    this.selection = createSelection();
    this.selectionMode = !els.select;
    els.select?.addEventListener('click', () => this.setSelectionMode(!this.selectionMode));
    const collapsed = windowState.get('collapsed');
    this.collapsed = new Set(Array.isArray(collapsed) ? collapsed : []);

    this.els.search.addEventListener('input', () => {
      this.query = this.els.search.value;
      this.#renderList();
    });
    this.els.list.addEventListener('click', (e) => this.#onListClick(e));
    this.els.list.addEventListener('keydown', (e) => this.#onListKeydown(e));
    this.els.tags.addEventListener('click', (e) => this.#onTagClick(e));
    this.els.list.addEventListener('dragstart', (e) => this.#onDragStart(e));
    this.els.list.addEventListener('dragover', (e) => this.#onDragOver(e));
    this.els.list.addEventListener('drop', (e) => this.#onDrop(e));
    this.els.list.addEventListener('dragend', () => this.#clearDrag());
    this.els.list.addEventListener('scroll', () => this.#onScroll(), { passive: true });
    if (this.els.sort) {
      this.els.sort.value = this.#sortMode();
      this.els.sort.addEventListener('change', () => {
        const mode = SORT_MODES.includes(this.els.sort.value) ? this.els.sort.value : 'updated';
        this.db.setConfig({ sortMode: mode });
        this.#renderList();
      });
    }
  }

  setActive(id) {
    this.activeId = id;
    this.#markActive();
  }

  focusSearch() {
    this.els.search.focus();
    this.els.search.select();
  }

  getSearchState() {
    return { query: this.query, sortMode: this.#sortMode(), activeTag: this.activeTag };
  }

  applySearchState({ query = '', sortMode = 'updated', activeTag = null } = {}) {
    this.query = String(query ?? '');
    this.activeTag = typeof activeTag === 'string' && activeTag ? activeTag : null;
    this.els.search.value = this.query;
    const mode = SORT_MODES.includes(sortMode) ? sortMode : 'updated';
    if (this.db.config.sortMode !== mode) this.db.setConfig({ sortMode: mode });
    if (this.els.sort) this.els.sort.value = mode;
    this.render();
    return this._rows?.length || 0;
  }

  setSelectionMode(enabled) {
    this.selectionMode = enabled;
    if (!enabled) this.clearSelection();
    if (this.els.select) {
      this.els.select.textContent = enabled ? 'Done' : 'Select';
      this.els.select.setAttribute('aria-pressed', String(enabled));
      this.els.select.setAttribute('aria-label', enabled ? 'Done selecting notes' : 'Select notes');
    }
    this.#renderList();
  }

  getSelection() {
    return [...this.selection.ids];
  }

  clearSelection() {
    if (!this.selection.ids.size) return;
    this.selection = createSelection();
    this.#paintWindow();
    this.onSelectionChange([]);
  }

  focusSelectionControl(id) {
    if (!id || !(this._rows || []).some((row) => row.note.id === id)) return false;
    if (!this.selectionMode) this.setSelectionMode(true);
    this.reveal(id);
    const control = this.els.list.querySelector(`.note-item[data-id="${CSS.escape(id)}"] [data-select]`);
    control?.focus();
    return Boolean(control);
  }

  scheduleRender() {
    if (this._renderFrame != null) return;
    this._renderFrame = requestAnimationFrame(() => {
      this._renderFrame = null;
      if (this.els.list.isConnected) this.render();
    });
  }

  render() {
    if (this._renderFrame != null) {
      cancelAnimationFrame(this._renderFrame);
      this._renderFrame = null;
    }
    if (this.els.sort) this.els.sort.value = this.#sortMode();
    this.#renderTags();
    this.#renderList();
  }

  // --- tag filter ---------------------------------------------------------

  #renderTags() {
    const counts = [...this.db.tagCounts().entries()].sort((a, b) => a[0].localeCompare(b[0]));
    if (counts.length === 0) {
      this.els.tags.innerHTML = '';
      return;
    }
    // The space after the tag keeps "#tag 2" as two words, so the visible text stays part of the
    // aria-label (WCAG 2.5.3, axe label-content-name-mismatch). The flex gap hides it visually.
    const chips = counts
      .map(
        ([tag, n]) => `
        <button class="tag-chip ${this.activeTag === tag ? 'tag-chip--on' : ''}" data-tag="${escapeHtml(tag)}" aria-pressed="${this.activeTag === tag}" aria-label="Filter by ${escapeHtml(tag)}, ${n} notes">
          #${escapeHtml(tag)} <span class="tag-chip__n">${n}</span>
        </button>`,
      )
      .join('');
    const clear = this.activeTag
      ? `<button class="tag-chip tag-chip--clear" data-tag="">${icon('x')} Clear filter</button>`
      : '';
    this.els.tags.innerHTML = '<span class="tag-filter__label">Filter by tag</span>' + chips + clear;
  }

  #onTagClick(e) {
    const btn = e.target.closest('.tag-chip');
    if (!btn) return;
    const tag = btn.dataset.tag;
    this.activeTag = tag === '' || tag === this.activeTag ? null : tag;
    this.render();
  }

  // --- ordering + rows ----------------------------------------------------

  #sortMode() {
    const m = this.db.config?.sortMode;
    return SORT_MODES.includes(m) ? m : 'updated';
  }

  #siblingComparator() {
    // Reuse locale setup for this sort, including timestamp ties in large vaults.
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' });
    const byTitle = (a, b) => collator.compare(a.title || '', b.title || '');
    const orders = new Map();
    const order = (note) => {
      if (!orders.has(note)) orders.set(note, manualOrder(note));
      return orders.get(note);
    };
    const base = {
      updated: (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
      created: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
      title: byTitle,
      manual: (a, b) => (order(a) ?? Infinity) - (order(b) ?? Infinity) || 0,
    }[this.#sortMode()];
    // Equal timestamps (or titles) fall back to title, then id, so the order is
    // the same on every render instead of following storage load order.
    const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || base(a, b) || byTitle(a, b) || byId(a, b);
  }

  /** @returns {{ rows:{note,depth,hasChildren,collapsed,titlePositions}[], searching:boolean }} */
  #currentRows() {
    const { text, filters } = parseQuery(this.query);
    const live = filters.archived === true ? this.db.getArchived() : this.db.getAllNotes();
    const q = text.trim();
    // A scoped filter (tag:/has:banner/is:pinned/in:title) counts as searching even
    // with no free text — otherwise the tree view would ignore the filter.
    const hasFilters =
      filters.tags.length > 0 ||
      filters.properties.length > 0 ||
      filters.hasBanner === true ||
      filters.pinned === true ||
      filters.inTitle === true ||
      filters.archived === true;
    const searching = !!q || !!this.activeTag || hasFilters;

    if (searching) {
      // Flat, relevance-ranked results (hierarchy is irrelevant while filtering).
      const filtered = live.filter(
        (n) => noteMatchesFilters(n, filters) && (!this.activeTag || n.tags.includes(this.activeTag)),
      );
      const scored = filtered
        .map((n) => {
          const s = q ? scoreNote(q, n, { inTitle: filters.inTitle }) : { score: 0, titlePositions: [] };
          return s ? { note: n, titlePositions: s.titlePositions, score: s.score } : null;
        })
        .filter(Boolean);
      if (q) scored.sort((a, b) => b.score - a.score || new Date(b.note.updatedAt) - new Date(a.note.updatedAt));
      else {
        const compare = this.#siblingComparator();
        scored.sort((a, b) => compare(a.note, b.note));
      }
      return {
        searching,
        rows: scored.map((r) => ({
          note: r.note,
          depth: 0,
          hasChildren: false,
          collapsed: false,
          titlePositions: r.titlePositions,
        })),
      };
    }

    // Outline tree. First prune collapsed ids that no longer refer to a parent
    // note (deleted/purged), so session state can't grow without bound.
    if (this.collapsed.size) {
      const parentIds = new Set();
      for (const n of live) if (n.parentId) parentIds.add(n.parentId);
      let pruned = false;
      for (const id of [...this.collapsed])
        if (!parentIds.has(id)) {
          this.collapsed.delete(id);
          pruned = true;
        }
      if (pruned) this.windowState.set({ collapsed: [...this.collapsed] });
    }
    const forest = buildForest(live, { sort: this.#siblingComparator() });
    return { searching, rows: flattenForest(forest, this.collapsed).map((r) => ({ ...r, titlePositions: [] })) };
  }

  #renderList() {
    // Never rebuild the list mid-drag — it would detach the dragged row and
    // strand dragId. Defer and flush when the drag ends.
    if (this.dragId) {
      this._pendingRender = true;
      return;
    }
    const { rows, searching } = this.#currentRows();
    this._rows = rows;
    this._searching = searching;
    const visibleIds = new Set(rows.map((row) => row.note.id));
    const selectedBefore = this.selection.ids.size;
    this.selection = pruneSelection(this.selection, (id) => visibleIds.has(id));
    if (this.selection.ids.size !== selectedBefore) this.onSelectionChange(this.getSelection());
    const total =
      parseQuery(this.query).filters.archived === true ? this.db.getArchived().length : this.db.getAllNotes().length;
    this.els.count.textContent = searching
      ? `${rows.length} match${rows.length === 1 ? '' : 'es'}`
      : `${total} note${total === 1 ? '' : 's'}`;

    if (rows.length === 0) {
      this.els.list.innerHTML = `<p class="muted note-list__empty">${
        searching ? 'No matching notes.' : 'No notes yet — create one!'
      }</p>`;
      this._window = null;
      return;
    }
    this.#paintWindow();
  }

  /** Render only the visible slice of rows (windowing) for large lists. Below the
   *  threshold, renders everything (keeps drag/click simple for the common case). */
  #paintWindow() {
    const rows = this._rows || [];
    const virtualize = rows.length > VIRTUALIZE_THRESHOLD;
    let start = 0;
    let end = rows.length;
    if (virtualize) {
      const viewport = this.els.list.clientHeight || 600;
      // Clamp a stale scroll position (e.g. after collapsing a big subtree the
      // content shrank) so the window can't end up past the content -> blank list.
      const maxScroll = Math.max(0, rows.length * ROW_STRIDE - viewport);
      if (this.els.list.scrollTop > maxScroll) this.els.list.scrollTop = maxScroll;
      const scrollTop = this.els.list.scrollTop;
      start = Math.max(0, Math.floor(scrollTop / ROW_STRIDE) - OVERSCAN);
      end = Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW_STRIDE) + OVERSCAN);
    }
    const topPad = start * ROW_STRIDE;
    const botPad = (rows.length - end) * ROW_STRIDE;
    const freeText = parseQuery(this.query).text.trim();
    const parts = [];
    if (topPad) parts.push(`<div class="note-list__pad" style="height:${topPad}px"></div>`);
    for (let i = start; i < end; i++) parts.push(this.#rowHtml(rows[i], freeText));
    if (botPad) parts.push(`<div class="note-list__pad" style="height:${botPad}px"></div>`);
    // Redrawing must not drop keyboard focus out of the list.
    const active = this.els.list.contains(document.activeElement) ? document.activeElement : null;
    const activeId = active?.closest('.note-item')?.dataset.id;
    const control = ['open', 'twist', 'add', 'pin', 'select'].find((name) => active && name in active.dataset);
    this.els.list.innerHTML = parts.join('');
    if (activeId && control)
      this.els.list
        .querySelector(`.note-item[data-id="${CSS.escape(activeId)}"] [data-${control}]`)
        ?.focus({ preventScroll: true });
    this._window = { start, end, virtualize };
    this.#markActive();
  }

  #onScroll() {
    if (!this._window?.virtualize || this.dragId) return;
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this._window?.virtualize && !this.dragId) this.#paintWindow();
    });
  }

  #rowHtml(row, freeText) {
    const { note, depth, hasChildren, collapsed, titlePositions } = row;
    const title = titlePositions.length
      ? fuzzyHighlight(note.title || 'Untitled', titlePositions)
      : this.#hlSubstring(note.title || 'Untitled', freeText);
    const twist = hasChildren
      ? `<button class="note-item__twist" data-twist aria-label="${collapsed ? 'Expand' : 'Collapse'}" aria-expanded="${!collapsed}">${icon(collapsed ? 'chevron-right' : 'chevron-down')}</button>`
      : `<span class="note-item__twist note-item__twist--leaf" aria-hidden="true"></span>`;
    return `
        <div class="note-item ${note.id === this.activeId ? 'note-item--on' : ''} ${note.pinned ? 'note-item--pinned' : ''} ${note.isArchived ? 'note-item--archived' : ''} ${this.selection.ids.has(note.id) ? 'note-item--selected' : ''}"
             data-id="${escapeHtml(note.id)}" draggable="true" style="--depth:${depth}"${note.id === this.activeId ? ' aria-current="page"' : ''}>
          <button type="button" class="note-item__select" data-select ${this.selectionMode ? '' : 'hidden'} role="checkbox" aria-checked="${this.selection.ids.has(note.id)}" aria-label="Select ${escapeHtml(note.title || 'Untitled')}">${this.selection.ids.has(note.id) ? icon('check') : ''}</button>
          ${twist}
          <button class="note-item__main" data-open>
            <span class="note-item__title">${title}</span>
            <span class="note-item__snippet">${this.#hlSubstring(truncate(this.#snippet(note), 90), freeText)}</span>
            <span class="note-item__meta">
              ${this.#sortMode() === 'title' ? '' : formatDate(this.#sortMode() === 'created' ? note.createdAt : note.updatedAt)}
              ${this.activeTag ? '' : note.tags.map((t) => '#' + escapeHtml(t)).join(' ')}
            </span>
          </button>
          ${note.isArchived ? '<span class="note-item__state">Archived</span>' : `<button class="note-item__add" data-add title="New sub-note" aria-label="New sub-note">＋</button><button class="note-item__pin" data-pin title="${note.pinned ? 'Unpin' : 'Pin to top'}" aria-label="Pin note" aria-pressed="${note.pinned}">${icon('pin')}</button>`}
        </div>`;
  }

  /** The note's own words: its properties are not a preview. */
  #snippet(note) {
    const split = splitFrontmatterSource(note.content);
    return split.hasFrontmatter ? split.body.trimStart() : note.content;
  }

  #onListClick(e) {
    const item = e.target.closest('.note-item');
    if (!item) return;
    const id = item.dataset.id;
    if (e.target.closest('[data-select]')) {
      this.#toggleSelected(id, e.shiftKey);
      return;
    }
    if (e.target.closest('[data-twist]')) {
      this.#toggleCollapse(id);
      return;
    }
    if (e.target.closest('[data-pin]')) {
      this.onTogglePin?.(id);
      return;
    }
    if (e.target.closest('[data-add]')) {
      this.onNewChild?.(id);
      return;
    }
    const note = this.db.notes.get(id);
    if (note?.isArchived) this.onOpenArchived(id);
    else this.onOpen(id);
  }

  #toggleSelected(id, range = false) {
    const ordered = (this._rows || []).map((row) => row.note.id);
    this.selection = toggleSelection(this.selection, id, ordered, { range });
    this.#paintWindow();
    this.onSelectionChange(this.getSelection());
    this.focusSelectionControl(id);
  }

  /** Siblings of a row in the order shown, with their parent. Null while a search flattens the tree. */
  #siblings(id) {
    const rows = this._rows || [];
    const live = new Set(rows.map((row) => row.note.id));
    const parentOf = (note) => (live.has(note.parentId) ? note.parentId : null);
    const row = rows.find((r) => r.note.id === id);
    if (!row || this.#searching()) return null;
    const parentId = parentOf(row.note);
    return {
      parentId,
      ids: rows.filter((r) => parentOf(r.note) === parentId && r.depth === row.depth).map((r) => r.note.id),
    };
  }

  #searching() {
    return this._searching === true;
  }

  /** Put a note before or after another one, or first inside it, and keep that order. */
  #place(id, targetId, where) {
    const target = (this._rows || []).find((row) => row.note.id === targetId);
    const group =
      where === 'inside'
        ? this.#siblings(this._rows[this._rows.indexOf(target) + 1]?.note.id) // its first child
        : this.#siblings(targetId);
    if (!target || !group) return null;
    const ids = group.ids.filter((x) => x !== id);
    ids.splice(where === 'inside' ? 0 : ids.indexOf(targetId) + (where === 'after' ? 1 : 0), 0, id);
    const seed = this.#sortMode() !== 'manual';
    if (ids.join() === group.ids.join() && !seed) return null;
    return this.onPlace?.(id, group.parentId, ids, seed);
  }

  /** Move a note one place among its siblings. A promise, or null when it is already at the end. */
  moveBy(id, step) {
    const group = this.#siblings(id);
    const other = group?.ids[group.ids.indexOf(id) + step];
    return other ? this.#place(id, other, step < 0 ? 'before' : 'after') : null;
  }

  #onListKeydown(event) {
    const row = event.target.closest('.note-item');
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (row && step && event.altKey && event.shiftKey) {
      event.preventDefault();
      const { id } = row.dataset;
      void this.moveBy(id, step)?.then(() => {
        this.render();
        this.reveal(id);
        this.els.list.querySelector(`.note-item[data-id="${CSS.escape(id)}"] [data-open]`)?.focus();
      });
      return;
    }
    const select = event.target.closest('[data-select]');
    const item = select?.closest('.note-item');
    const ordered = (this._rows || []).map((row) => row.note.id);
    if (select && event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const index = ordered.indexOf(item.dataset.id);
      const target = ordered[Math.max(0, Math.min(ordered.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (!this.selection.ids.has(item.dataset.id)) this.#toggleSelected(item.dataset.id);
      this.#toggleSelected(target, true);
      this.els.list.querySelector(`.note-item[data-id="${CSS.escape(target)}"] [data-select]`)?.focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && this.els.list.contains(event.target)) {
      event.preventDefault();
      const focusId = item?.dataset.id || ordered[0] || null;
      this.selection = createSelection(ordered, ordered[0] || null);
      this.#paintWindow();
      this.onSelectionChange(this.getSelection());
      this.focusSelectionControl(focusId);
    }
  }

  #toggleCollapse(id) {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.windowState.set({ collapsed: [...this.collapsed] });
    this.#renderList();
  }

  /** Ensure a note is visible by expanding all its ancestors. Returns whether anything changed. */
  expandTo(id) {
    let changed = false;
    for (const anc of this.db.ancestorsOf(id)) {
      if (this.collapsed.delete(anc.id)) changed = true;
    }
    if (changed) this.windowState.set({ collapsed: [...this.collapsed] });
    return changed;
  }

  /** Reveal a note: expand collapsed ancestors AND (when virtualized) scroll it into
   *  the render window so the opened note is visible and can be highlighted. */
  reveal(id) {
    if (this.expandTo(id)) this.#renderList(); // fresh _rows incl. the revealed descendant
    if (!this._window?.virtualize) return;
    const idx = (this._rows || []).findIndex((r) => r.note.id === id);
    if (idx < 0) return;
    if (idx >= this._window.start && idx < this._window.end) return; // already rendered
    const viewport = this.els.list.clientHeight || 600;
    const max = Math.max(0, this._rows.length * ROW_STRIDE - viewport);
    this.els.list.scrollTop = Math.max(0, Math.min(idx * ROW_STRIDE, max));
    this.#paintWindow();
  }

  #markActive() {
    this.els.list.querySelectorAll('.note-item').forEach((el) => {
      const on = el.dataset.id === this.activeId;
      el.classList.toggle('note-item--on', on);
      if (on) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  }

  // --- drag to re-nest ----------------------------------------------------

  #onDragStart(e) {
    const item = e.target.closest('.note-item');
    if (!item) return;
    if (e.target.closest('[data-select]')) {
      e.preventDefault();
      return;
    }
    this.dragId = item.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', this.dragId);
    } catch {
      /* some browsers */
    }
    item.classList.add('note-item--dragging');
  }

  #onDragOver(e) {
    if (!this.dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    this.#clearDropMarks();
    const item = e.target.closest('.note-item');
    if (item && item.dataset.id !== this.dragId)
      item.classList.add('note-item--drop-' + this.#dropZone(item, e.clientY));
    else if (e.target === this.els.list || e.target.closest('.note-list__pad'))
      this.els.list.classList.add('note-list--drop-root');
  }

  /** The edges of a row mean between rows; the middle means inside it. */
  #dropZone(item, y) {
    if (!this.onPlace || this.#searching()) return 'into';
    const box = item.getBoundingClientRect();
    const at = (y - box.top) / box.height;
    if (at < 0.25) return 'before';
    if (at <= 0.75) return 'into';
    // Below an open note is the top of its children.
    return item.querySelector('[data-twist][aria-expanded="true"]') ? 'inside' : 'after';
  }

  #onDrop(e) {
    if (!this.dragId) return;
    e.preventDefault();
    const item = e.target.closest('.note-item');
    const dragged = this.dragId;
    const zone = item && this.#dropZone(item, e.clientY);
    this.#clearDrag();
    if (item) {
      if (item.dataset.id === dragged) return; // dropped on itself — no-op
      if (zone !== 'into') {
        void this.#place(dragged, item.dataset.id, zone);
        return;
      }
      this.onReparent?.(dragged, item.dataset.id); // nest under target
    } else if (e.target === this.els.list || e.target.closest('.note-list__pad')) {
      this.onReparent?.(dragged, null); // genuine empty space or a virtualization pad — move to top level
    }
    // else: an ambiguous near-miss between rows — do nothing (don't silently un-nest)
  }

  #clearDropMarks() {
    this.els.list.classList.remove('note-list--drop-root');
    for (const zone of ['into', 'before', 'after', 'inside'])
      for (const el of this.els.list.querySelectorAll('.note-item--drop-' + zone))
        el.classList.remove('note-item--drop-' + zone);
  }

  #clearDrag() {
    this.dragId = null;
    this.#clearDropMarks();
    this.els.list.querySelectorAll('.note-item--dragging').forEach((el) => {
      el.classList.remove('note-item--dragging');
    });
    if (this._pendingRender) {
      this._pendingRender = false;
      this.#renderList();
    } // flush a render deferred during the drag
  }

  /** Escape text, then highlight literal occurrences of `query`, safe against entities. */
  #hlSubstring(text, query) {
    const raw = String(text ?? '');
    const q = query.trim();
    if (!q) return escapeHtml(raw);
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    let out = '';
    let last = 0;
    for (const m of raw.matchAll(re)) {
      out += escapeHtml(raw.slice(last, m.index)) + '<mark>' + escapeHtml(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    return out + escapeHtml(raw.slice(last));
  }
}
