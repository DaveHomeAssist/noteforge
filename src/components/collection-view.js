import * as niModule from '../utils/notion-import.js';
// Collections main-area view: saved Table and Board views over a collection's
// child notes, plus the Notion CSV / Markdown import dialog. Lazy chunk: loaded
// only when a collection is opened or an import starts.

import css from './collection-view.css?inline';
if (!document.getElementById('cv-css')) {
  const st = document.createElement('style');
  st.id = 'cv-css';
  st.textContent = css;
  document.head.append(st);
}
import { MainViewHost, createMainViewSection } from './main-view.js';
import { Modal } from './modal.js';
import {
  NO_VALUE,
  TITLE_COLUMN,
  applyView,
  cellValue,
  collectionMembers,
  columnFor,
  createRow,
  createView,
  groupRows,
  isComputed,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  isEmptyValue,
  linkLabel,
  listCollections,
  moveRowToGroup,
  readCollection,
  reorderColumns,
  shiftColumn,
  virtualWindow,
  setRowCell,
  text,
  updateView,
  VIEW_TYPES,
  VIRTUAL_THRESHOLD,
  calendarMonth,
  dateColumns,
  timelineLayout,
  visibleColumns,
} from '../utils/collections.js';

const OPS = [
  ['equals', 'is'],
  ['not_equals', 'is not'],
  ['contains', 'contains'],
  ['not_empty', 'is not empty'],
  ['empty', 'is empty'],
];
const GROUPABLE = ['select', 'status', 'multi-select', 'boolean'];
const viewLabel = (t) => t[0].toUpperCase() + t.slice(1);
const VIEW_ICONS = ['', '▥ ', '≡ ', '⊞ ', '▦ ', '▬ '];
const WEEKDAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');

/** Tiny hyperscript: h('button', {onclick, class: 'x'}, 'text', child). */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child);
  return el;
}
const opt = (value, label, selected) => h('option', { value, selected: selected && value === selected }, label);
const options = (names, selected) => names.map((n) => opt(n, n, selected ?? ''));
const gbtn = (label, onclick, props) =>
  h('button', { type: 'button', class: 'btn btn--ghost', onclick, ...props }, label);

function valueNodes(value, column) {
  if (column.type === 'boolean') return [value === true ? '✓' : ''];
  if (Array.isArray(value)) return value.map((entry) => h('span', { class: 'cv-chip' }, linkLabel(entry)));
  if (isEmptyValue(value)) return [];
  if (column.type === 'select' || column.type === 'status')
    return [h('span', { class: 'cv-chip cv-chip--' + column.type }, String(value))];
  if (column.type === 'url' && /^https?:\/\//i.test(String(value)))
    return [
      h(
        'a',
        {
          href: value,
          target: '_blank',
          rel: 'noopener noreferrer',
          'data-external': true,
        },
        String(value),
      ),
    ];
  return [text(value)];
}

export class CollectionView {
  constructor(db, host) {
    this.db = db;
    this.host = host;
    this.title = h('h2', { class: 'modal__title', id: 'collection-view-title' }, 'Collections');
    this.subtitle = h('p', { class: 'muted' });
    this.toolbar = h('div', { class: 'cv__toolbar' });
    this.filtersEl = h('div', { class: 'cv__filters', hidden: true });
    this.body = h('div', { class: 'cv__body', tabindex: '-1' });
    this.status = h('span', { role: 'status', 'aria-live': 'polite' });
    this.section = createMainViewSection({
      id: 'collection-view',
      view: 'collections',
      labelledBy: 'collection-view-title',
      html: '',
    });
    this.section.append(
      h(
        'div',
        { class: 'main-view__page cv' },
        h(
          'header',
          { class: 'modal__header' },
          h('div', {}, this.title, this.subtitle),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost',
              'data-close': true,
              'aria-label': 'Close collections',
            },
            '✕',
          ),
        ),
        this.toolbar,
        this.filtersEl,
        this.body,
        h(
          'footer',
          { class: 'cv__footer' },
          this.status,
          h('button', { type: 'button', class: 'btn btn--ghost', 'data-close': true }, 'Close'),
        ),
      ),
    );
    this.host$ = new MainViewHost(this.section, {
      view: 'collections',
      initialFocus: () => this.body,
    });
    this.collectionId = null;
    this.viewId = null;
    this.draft = null;
    this.showFilters = false;
    this.editing = false;
    this.dragCard = null;
    this.focusCard = null;
    this.token = 0;
    db.subscribe(() => {
      if (this.open && !this.editing) void this.render();
    });
    this.body.addEventListener('dragover', (e) => {
      const group = this.dragCard && e.target.closest('[data-group]');
      if (!group) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (group.classList.contains('cv__group--over')) return;
      this.#clearOver();
      group.classList.add('cv__group--over');
    });
    this.body.addEventListener('dragleave', (e) => {
      const group = e.target.closest?.('[data-group]');
      if (group && e.relatedTarget && !group.contains(e.relatedTarget)) group.classList.remove('cv__group--over');
    });
    this.body.addEventListener('drop', (e) => {
      const group = e.target.closest('[data-group]');
      const rowId = this.dragCard || e.dataTransfer.getData('text/plain');
      this.dragCard = null;
      this.#clearOver();
      if (group && rowId) {
        e.preventDefault();
        void this.#move(rowId, group.dataset.group);
      }
    });
  }

  get open() {
    return this.host$.isOpen;
  }

  async show(collectionId = null, viewId = null) {
    this.collectionId = collectionId;
    this.viewId = viewId;
    this.draft = null;
    this.host.flushDrafts?.();
    this.host$.open();
    await this.render();
  }

  async render() {
    const token = ++this.token;
    const collection = this.collectionId ? await readCollection(this.db.getNote(this.collectionId)) : null;
    if (token !== this.token) return;
    this.toolbar.replaceChildren();
    this.filtersEl.replaceChildren();
    this.body.replaceChildren();
    if (!collection) return this.#renderIndex();
    const { rows, views } = await collectionMembers(this.db, collection.id);
    const saved = views.find((view) => view.id === this.viewId) || null;
    const base = saved || {
      id: null,
      title: 'All rows',
      type: 'table',
      filters: [],
      sorts: [],
      groupBy: null,
      dateBy: null,
      endDateBy: null,
      columns: null,
      widths: {},
    };
    const view = { ...base, ...(this.draft || {}) };
    if (token !== this.token) return;
    this.state = { collection, rows, view };
    const shown = applyView(rows, view, collection);
    const columns = visibleColumns(collection, view);
    this.title.textContent = collection.title;
    this.subtitle.textContent = shown.length + ' of ' + rows.length + ' rows · ' + view.title;
    const pick = (id, viewId) => {
      this.collectionId = id;
      this.viewId = viewId;
      this.draft = null;
      void this.render();
    };
    const collections = await listCollections(this.db);
    this.toolbar.append(
      h(
        'label',
        { class: 'cv__pick' },
        'Collection ',
        h(
          'select',
          { onchange: (e) => pick(e.target.value, null) },
          collections.map((c) => opt(c.id, c.title, collection.id)),
        ),
      ),
      h(
        'div',
        { class: 'cv__tabs', role: 'tablist', 'aria-label': 'Saved views' },
        [{ id: null, title: 'All rows', type: 'table' }, ...views].map((v) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: 'cv__tab',
              'aria-selected': String((v.id || null) === (view.id || null)),
              onclick: () => pick(collection.id, v.id),
            },
            (VIEW_ICONS[VIEW_TYPES.indexOf(v.type)] || '') + v.title,
          ),
        ),
      ),
      h(
        'div',
        { class: 'cv__actions' },
        h(
          'select',
          {
            class: 'cv__type',
            'aria-label': 'View type',
            onchange: (e) => {
              this.#draftView().type = e.target.value;
              void this.render();
            },
          },
          VIEW_TYPES.map((t) => opt(t, viewLabel(t), view.type)),
        ),
        gbtn(
          'Filter & sort' +
            (view.filters.length + view.sorts.length ? ' (' + (view.filters.length + view.sorts.length) + ')' : ''),
          () => {
            this.showFilters = !this.showFilters;
            void this.render();
          },
          { 'aria-expanded': String(this.showFilters) },
        ),
        (view.type === 'table' || view.type === 'list' || view.type === 'gallery') &&
          h(
            'details',
            { class: 'cv__columns', open: this.columnsOpen },
            h(
              'summary',
              { class: 'btn btn--ghost' },
              'Columns (' + (columns.length - 1) + '/' + collection.schema.length + ')',
            ),
            h(
              'div',
              { class: 'cv__columns-list' },
              collection.schema.map((c) =>
                h(
                  'label',
                  {},
                  h('input', {
                    type: 'checkbox',
                    checked: columns.includes(c.name),
                    onchange: (e) => this.#toggleColumn(c.name, e.target.checked),
                  }),
                  ' ' + c.name,
                ),
              ),
            ),
          ),
        gbtn(view.id ? 'Save view' : 'Save as view', () => void this.#saveView()),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--primary',
            onclick: () => void this.#newRow(),
          },
          '+ New row',
        ),
      ),
    );
    this.filtersEl.hidden = !this.showFilters;
    if (this.showFilters) this.#renderFilters(collection, view);
    (
      ({
        board: () => this.#renderBoard(collection, view, shown),
        list: () => this.#renderList(collection, shown, columns),
        gallery: () => this.#renderGallery(collection, shown, columns),
        calendar: () => this.#renderCalendar(collection, view, shown),
        timeline: () => this.#renderTimeline(collection, view, shown),
      })[view.type] || (() => this.#renderTable(collection, view, shown, columns))
    )();
  }

  async #renderIndex() {
    const collections = await listCollections(this.db);
    this.title.textContent = 'Collections';
    this.subtitle.textContent = collections.length + ' collections';
    this.filtersEl.hidden = true;
    this.state = null;
    this.body.append(
      collections.length
        ? h(
            'ul',
            { class: 'cv__index' },
            collections.map((c) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'cv__index-item',
                    onclick: () => {
                      this.collectionId = c.id;
                      this.viewId = null;
                      void this.render();
                    },
                  },
                  h('strong', {}, c.title),
                  h(
                    'span',
                    { class: 'muted' },
                    c.schema.length + ' columns · ' + this.db.childrenOf(c.id).length + ' notes',
                  ),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted cv__empty' }, 'No collections yet. Import a Notion database CSV to create one.'),
    );
  }

  #draftView() {
    const { view } = this.state;
    this.draft ||= {
      type: view.type,
      filters: structuredClone(view.filters),
      sorts: structuredClone(view.sorts),
      groupBy: view.groupBy,
      dateBy: view.dateBy ?? null,
      endDateBy: view.endDateBy ?? null,
      columns: view.columns ? [...view.columns] : null,
      widths: { ...(view.widths || {}) },
    };
    return this.draft;
  }

  #renderFilters(collection, view) {
    const names = [TITLE_COLUMN, ...collection.schema.map((c) => c.name)];
    const change = (fn) => (e) => {
      fn(this.#draftView(), e.target.value);
      void this.render();
    };
    this.filtersEl.append(
      ...view.filters.map((f, i) =>
        h(
          'div',
          { class: 'cv__filter', 'data-filter': i },
          h(
            'select',
            {
              'aria-label': 'Filter property',
              onchange: change((d, v) => (d.filters[i].property = v)),
            },
            options(names, f.property),
          ),
          h(
            'select',
            {
              'aria-label': 'Filter condition',
              onchange: change((d, v) => (d.filters[i].op = v)),
            },
            OPS.map(([op, label]) => opt(op, label, f.op)),
          ),
          h('input', {
            type: 'text',
            'aria-label': 'Filter value',
            placeholder: 'Value, or a, b for any of',
            value: f.values.join(', '),
            disabled: f.op === 'empty' || f.op === 'not_empty',
            onchange: change(
              (d, v) =>
                (d.filters[i].values = v
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)),
            ),
          }),
          gbtn(
            '✕',
            change((d) => d.filters.splice(i, 1)),
            { 'aria-label': 'Remove filter' },
          ),
        ),
      ),
      ...view.sorts.map((s, i) =>
        h(
          'div',
          { class: 'cv__filter', 'data-sort': i },
          h('span', { class: 'muted' }, 'Sort'),
          h(
            'select',
            {
              'aria-label': 'Sort property',
              onchange: change((d, v) => (d.sorts[i].property = v)),
            },
            options(names, s.property),
          ),
          h(
            'select',
            {
              'aria-label': 'Sort direction',
              onchange: change((d, v) => (d.sorts[i].direction = v)),
            },
            opt('asc', 'Ascending', s.direction),
            opt('desc', 'Descending', s.direction),
          ),
          gbtn(
            '✕',
            change((d) => d.sorts.splice(i, 1)),
            { 'aria-label': 'Remove sort' },
          ),
        ),
      ),
      h(
        'div',
        { class: 'cv__filter-actions' },
        gbtn(
          '+ Filter',
          change((d) =>
            d.filters.push({
              property: collection.schema[0]?.name || TITLE_COLUMN,
              op: 'equals',
              values: [],
            }),
          ),
        ),
        gbtn(
          '+ Sort',
          change((d) => d.sorts.push({ property: TITLE_COLUMN, direction: 'asc' })),
        ),
        h(
          'label',
          {},
          'Group by ',
          h(
            'select',
            { onchange: change((d, v) => (d.groupBy = v || null)) },
            h('option', { value: '' }, 'None'),
            options(
              collection.schema.filter((c) => GROUPABLE.includes(c.type)).map((c) => c.name),
              view.groupBy ?? '',
            ),
          ),
        ),
        this.draft && h('span', { class: 'muted' }, 'Unsaved view changes'),
      ),
    );
  }

  #toggleColumn(name, checked) {
    const { collection, view } = this.state;
    const current = visibleColumns(collection, view);
    const next = checked ? [...current, name] : current.filter((n) => n !== name);
    const base = view.columns?.length ? current : collection.schema.map((c) => c.name);
    const ordered = [...base, name].filter((n, i, all) => next.includes(n) && all.indexOf(n) === i);
    this.#draftView().columns = ordered.length === collection.schema.length ? null : ordered;
    this.columnsOpen = true;
    void this.render().then(() => {
      this.columnsOpen = false;
    });
  }

  #openNote(id) {
    this.host$.close();
    this.host.openNote(id);
  }

  #renderTable(collection, view, rows, columns) {
    const table = h(
      'table',
      { class: 'cv__table' },
      h('caption', { class: 'sr-only' }, view.title),
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Open')),
          columns.map((name) => {
            const sort = view.sorts[0]?.property === name ? view.sorts[0] : null;
            const movable = name !== TITLE_COLUMN;
            return h(
              'th',
              {
                scope: 'col',
                'data-head': name,
                draggable: movable ? 'true' : null,
                'aria-sort': sort ? (sort.direction === 'desc' ? 'descending' : 'ascending') : 'none',
              },
              h(
                'button',
                {
                  type: 'button',
                  class: 'cv__sort',
                  title: movable ? 'Sort. Alt+Left/Alt+Right moves this column.' : null,
                  onkeydown: (e) => {
                    if (!movable || !e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
                    e.preventDefault();
                    this.#reorder(name, null, e.key === 'ArrowLeft' ? -1 : 1);
                  },
                  onclick: () => {
                    this.#draftView().sorts = [
                      {
                        property: name,
                        direction: sort?.direction === 'asc' ? 'desc' : 'asc',
                      },
                    ];
                    void this.render();
                  },
                },
                name + (sort ? (sort.direction === 'desc' ? ' ↓' : ' ↑') : ''),
              ),
              h('span', {
                class: 'cv__resize',
                role: 'separator',
                'aria-orientation': 'vertical',
                tabindex: '0',
                'aria-label': 'Resize ' + name + ' column',
                onpointerdown: (e) => this.#startResize(e, name),
                onkeydown: (e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                  e.preventDefault();
                  const th = e.currentTarget.parentElement;
                  const step = e.key === 'ArrowLeft' ? -16 : 16;
                  this.#setWidth(name, th.getBoundingClientRect().width + step);
                  this.status.textContent = name + ' column ' + Math.round(th.getBoundingClientRect().width) + ' px.';
                },
              }),
            );
          }),
        ),
      ),
      h(
        'tbody',
        { 'data-rows': true },
        rows.length
          ? rows.map((row) => this.#rowEl(collection, columns, row))
          : h('tr', {}, h('td', { colspan: columns.length + 1, class: 'muted' }, 'No rows match this view.')),
      ),
    );
    const widths = view.widths || {};
    if (Object.keys(widths).length) {
      table.classList.add('cv__table--sized');
      table.append(
        h(
          'colgroup',
          {},
          h('col', { class: 'cv__col-open' }),
          columns.map((name) =>
            h('col', {
              'data-col': name,
              style: widths[name] ? 'width:' + widths[name] + 'px' : null,
            }),
          ),
        ),
      );
    }
    const scroll = h('div', { class: 'cv__scroll' }, table);
    this.body.append(scroll);
    this.#wireColumns(table);
    if (rows.length > VIRTUAL_THRESHOLD) this.#virtualize(scroll, table, collection, columns, rows);
  }

  #rowEl(collection, columns, row) {
    return h(
      'tr',
      { 'data-row': row.id },
      h(
        'td',
        {},
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--ghost cv__open',
            'aria-label': 'Open ' + row.title,
            onclick: () => this.#openNote(row.id),
          },
          '↗',
        ),
      ),
      columns.map((name) => {
        const column = columnFor(collection, name);
        const value = cellValue(row, name);
        const readonly = isComputed(column) || row.invalid;
        return h(
          'td',
          {
            class: 'cv__cell' + (readonly ? ' cv__cell--ro' : ''),
            'data-col': name,
            tabindex: readonly ? null : '0',
            'aria-label': name + ' of ' + row.title + ': ' + (text(value) || 'empty'),
            onclick: (e) => !e.target.closest('[data-external]') && this.#startEdit(e.currentTarget),
            onkeydown: (e) => {
              if (!this.editing && (e.key === 'Enter' || e.key === 'F2')) {
                e.preventDefault();
                this.#startEdit(e.currentTarget);
              }
            },
          },
          valueNodes(value, column),
          isComputed(column) && h('span', { class: 'cv__computed', title: 'Computed column (read-only)' }, ' ƒ'),
        );
      }),
    );
  }

  // --- column resize and reorder -------------------------------------------

  #wireColumns(table) {
    table.addEventListener('dragstart', (e) => {
      const th = e.target.closest?.('th[data-head]');
      if (th?.draggable !== true) return e.preventDefault();
      this.dragColumn = th.dataset.head;
      e.dataTransfer.setData('text/x-cv-column', th.dataset.head);
      e.dataTransfer.effectAllowed = 'move';
    });
    table.addEventListener('dragover', (e) => {
      if (this.dragColumn && e.target.closest?.('th[data-head]')) e.preventDefault();
    });
    table.addEventListener('drop', (e) => {
      const th = e.target.closest?.('th[data-head]');
      const name = this.dragColumn;
      this.dragColumn = null;
      if (!th || !name) return;
      e.preventDefault();
      const heads = [...table.querySelectorAll('th[data-head]')].map((x) => x.dataset.head);
      const target = th.dataset.head;
      const after = heads.indexOf(name) < heads.indexOf(target);
      const before = after ? (heads[heads.indexOf(target) + 1] ?? null) : target;
      this.#reorder(name, target === TITLE_COLUMN ? (heads[1] ?? null) : before);
    });
    table.addEventListener('dragend', () => {
      this.dragColumn = null;
    });
  }

  #shownColumns() {
    const { collection, view } = this.state;
    return visibleColumns(collection, view);
  }

  #reorder(name, before, step = 0) {
    const shown = this.#shownColumns();
    const next = step ? shiftColumn(shown, name, step) : reorderColumns(shown, name, before);
    if (next.join('\u0000') === shown.join('\u0000')) return;
    this.#draftView().columns = next;
    const index = next.indexOf(name);
    this.status.textContent = 'Moved ' + name + ' to column ' + (index + 1) + '. Save view to keep it.';
    void this.render().then(() => {
      this.body.querySelector('th[data-head="' + CSS.escape(name) + '"] .cv__sort')?.focus();
    });
  }

  #applyWidths(table, widths) {
    let group = table.querySelector('colgroup');
    if (!group) {
      const heads = [...table.querySelectorAll('th[data-head]')].map((x) => x.dataset.head);
      group = h(
        'colgroup',
        {},
        h('col', { class: 'cv__col-open' }),
        heads.map((n) => h('col', { 'data-col': n })),
      );
      table.prepend(group);
    }
    table.classList.add('cv__table--sized');
    for (const col of group.querySelectorAll('col[data-col]')) {
      const w = widths[col.dataset.col];
      if (w) col.style.width = w + 'px';
    }
  }

  #setWidth(name, px) {
    const width = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(px)));
    const draft = this.#draftView();
    draft.widths[name] = width;
    const table = this.body.querySelector('.cv__table');
    if (table) this.#applyWidths(table, draft.widths);
    return width;
  }

  #startResize(e, name) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const th = handle.parentElement;
    const table = th.closest('table');
    // Freeze every column at its current width so only the dragged one changes.
    const draft = this.#draftView();
    for (const head of table.querySelectorAll('th[data-head]'))
      draft.widths[head.dataset.head] ??= Math.round(head.getBoundingClientRect().width);
    this.#applyWidths(table, draft.widths);
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add('cv__resize--active');
    const move = (ev) => this.#setWidth(name, startW + ev.clientX - startX);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('cv__resize--active');
      this.status.textContent =
        name + ' column ' + draft.widths[name] + ' px.' + (this.state.view.id ? ' Save view to keep it.' : '');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // --- virtualized rows ----------------------------------------------------

  #virtualize(scroll, table, collection, columns, rows) {
    const tbody = table.querySelector('tbody');
    let rowHeight = 0;
    let last = '';
    const paint = () => {
      if (!rowHeight) {
        const first = tbody.querySelector('tr[data-row]');
        rowHeight = first ? first.getBoundingClientRect().height : 0;
        if (!rowHeight) return;
      }
      const head = table.tHead?.getBoundingClientRect().height || 0;
      const w = virtualWindow(rows.length, scroll.scrollTop - head, scroll.clientHeight - head, rowHeight);
      const key = w.start + ':' + w.end;
      if (key === last) return;
      last = key;
      const spacer = (height) =>
        height > 0
          ? h(
              'tr',
              { class: 'cv__spacer', 'aria-hidden': 'true' },
              h('td', {
                colspan: columns.length + 1,
                style: 'height:' + height + 'px',
              }),
            )
          : null;
      tbody.replaceChildren(
        ...[
          spacer(w.top),
          ...rows.slice(w.start, w.end).map((row) => this.#rowEl(collection, columns, row)),
          spacer(w.bottom),
        ].filter(Boolean),
      );
    };
    scroll.dataset.virtual = String(rows.length);
    table.setAttribute('aria-rowcount', String(rows.length + 1));
    scroll.addEventListener('scroll', () => requestAnimationFrame(paint), {
      passive: true,
    });
    // Measure on the next frame, once layout exists.
    requestAnimationFrame(paint);
  }

  #clearOver() {
    for (const el of this.body.querySelectorAll('.cv__group--over')) el.classList.remove('cv__group--over');
  }

  #groupBy(collection, view) {
    return view.groupBy || collection.schema.find((c) => c.type === 'status' || c.type === 'select')?.name;
  }

  #empty(msg) {
    this.body.append(h('p', { class: 'muted cv__empty' }, msg));
  }

  #unsched(list) {
    return list.length > 0 && h('span', { class: 'muted cv__unsched' }, list.length + ' unscheduled');
  }

  #openBtn(row, cls, extra) {
    return h(
      'button',
      {
        type: 'button',
        class: cls,
        onclick: () => this.#openNote(row.id),
        ...extra,
      },
      row.title,
    );
  }

  #fields(row, cols, labeled) {
    return cols.map((col) => {
      const v = cellValue(row, col.name);
      if (isEmptyValue(v)) return null;
      return labeled
        ? h('div', { class: 'cv__card-field' }, h('span', { class: 'muted' }, col.name + ': '), ...valueNodes(v, col))
        : h('span', { title: col.name }, ...valueNodes(v, col));
    });
  }

  #extraCols(collection, columns) {
    return columns
      .filter((n) => n !== TITLE_COLUMN)
      .map((n) => columnFor(collection, n))
      .filter(Boolean);
  }

  #dateSel(label, cols, value, onSet, allowNone) {
    return h(
      'select',
      {
        'aria-label': label,
        onchange: (e) => {
          onSet(this.#draftView(), e.target.value);
          void this.render();
        },
      },
      allowNone && h('option', { value: '' }, 'None'),
      options(cols, value),
    );
  }

  #renderList(collection, rows, columns) {
    if (!rows.length) return this.#empty('No rows match this view.');
    const cols = this.#extraCols(collection, columns);
    this.body.append(
      h(
        'div',
        { class: 'cv__list', role: 'list' },
        rows.map((row) =>
          h(
            'div',
            { class: 'cv__list-row', role: 'listitem', 'data-row': row.id },
            this.#openBtn(row, 'cv__card-title'),
            h('span', { class: 'cv__list-props' }, this.#fields(row, cols, false)),
          ),
        ),
      ),
    );
  }

  #renderGallery(collection, rows, columns) {
    if (!rows.length) return this.#empty('No rows match this view.');
    const cols = this.#extraCols(collection, columns);
    this.body.append(
      h(
        'div',
        { class: 'cv__gallery' },
        rows.map((row) => {
          const b = row.banner;
          return h(
            'article',
            { class: 'cv__card cv__gcard', 'data-row': row.id },
            h(
              'div',
              {
                class: 'cv__cover' + (b ? '' : ' cv__cover--empty'),
                style: b?.type === 'gradient' ? 'background:' + b.value : null,
              },
              b?.type === 'image' &&
                h('img', {
                  src: b.value,
                  alt: '',
                  style: 'object-position:50% ' + (b.position ?? 50) + '%',
                }),
            ),
            h('div', { class: 'cv__gcard-body' }, this.#openBtn(row, 'cv__card-title'), this.#fields(row, cols, true)),
          );
        }),
      ),
    );
  }

  #dateProp(collection, view) {
    const cols = dateColumns(collection);
    const prop = cols.includes(view.dateBy) ? view.dateBy : cols[0] || null;
    if (!prop) this.#empty('Add a date column first.');
    return { cols, prop };
  }

  #renderCalendar(collection, view, rows) {
    const { cols, prop } = this.#dateProp(collection, view);
    if (!prop) return;
    const now = new Date();
    const today = now.toLocaleDateString('en-CA');
    this.calMonth ||= { year: now.getFullYear(), month: now.getMonth() };
    const cur = this.calMonth;
    const go = (y, m) => () => {
      const d = new Date(Date.UTC(y, m, 1));
      this.calMonth = { year: d.getUTCFullYear(), month: d.getUTCMonth() };
      void this.render();
    };
    const cal = calendarMonth(rows, prop, cur.year, cur.month);
    this.body.append(
      h(
        'div',
        { class: 'cv__cal' },
        h(
          'div',
          { class: 'cv__cal-head' },
          gbtn('‹', go(cur.year, cur.month - 1), {
            'aria-label': 'Previous month',
          }),
          gbtn('Today', go(now.getFullYear(), now.getMonth())),
          gbtn('›', go(cur.year, cur.month + 1), {
            'aria-label': 'Next month',
          }),
          h(
            'strong',
            { class: 'cv__cal-title' },
            new Date(Date.UTC(cur.year, cur.month, 1)).toLocaleDateString(undefined, {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            }),
          ),
          cols.length > 1 && this.#dateSel('Date property', cols, prop, (d, v) => (d.dateBy = v)),
          this.#unsched(cal.unscheduled),
        ),
        h(
          'div',
          { class: 'cv__cal-grid' },
          WEEKDAYS.map((d) => h('div', { class: 'cv__cal-dow muted' }, d)),
          cal.cells.map((cell) =>
            h(
              'div',
              {
                class:
                  'cv__cal-cell' +
                  (cell.inMonth ? '' : ' cv__cal-cell--out') +
                  (cell.iso === today ? ' cv__cal-cell--today' : ''),
                'data-date': cell.iso,
              },
              h('span', { class: 'cv__cal-day' }, String(cell.day)),
              cell.rows.map((r) => this.#openBtn(r, 'cv__cal-item', { 'data-row': r.id })),
            ),
          ),
        ),
      ),
    );
  }

  #renderTimeline(collection, view, rows) {
    const { cols, prop } = this.#dateProp(collection, view);
    if (!prop) return;
    const endProp = cols.includes(view.endDateBy)
      ? view.endDateBy
      : cols.find((c) => c !== prop && /end|due/i.test(c)) || null;
    const tl = timelineLayout(rows, prop, endProp);
    const base = tl.min ? Date.parse(tl.min + 'T00:00:00Z') : 0;
    const ticks = tl.min
      ? [0, 0.5, 1].map((f) => new Date(base + Math.round(f * (tl.days - 1)) * 86400000).toISOString().slice(0, 10))
      : [];
    this.body.append(
      h(
        'div',
        { class: 'cv__tl' },
        h(
          'div',
          { class: 'cv__cal-head' },
          ...(cols.length > 1
            ? [
                h(
                  'label',
                  {},
                  'Start ',
                  this.#dateSel('Start date property', cols, prop, (d, v) => (d.dateBy = v)),
                ),
                h(
                  'label',
                  {},
                  'End ',
                  this.#dateSel('End date property', cols, endProp || '', (d, v) => (d.endDateBy = v || null), true),
                ),
              ]
            : []),
          tl.min && h('span', { class: 'muted' }, tl.min + ' – ' + tl.max),
          this.#unsched(tl.unscheduled),
        ),
        !tl.items.length
          ? h('p', { class: 'muted cv__empty' }, 'No rows have a date in ' + prop + '.')
          : [
              h(
                'div',
                { class: 'cv__tl-axis muted' },
                h('span'),
                h(
                  'div',
                  { class: 'cv__tl-ticks' },
                  ticks.map((t) => h('span', {}, t)),
                ),
              ),
              h(
                'div',
                { class: 'cv__tl-rows' },
                tl.items.map((it) =>
                  h(
                    'div',
                    { class: 'cv__tl-row', 'data-row': it.row.id },
                    this.#openBtn(it.row, 'cv__card-title'),
                    h(
                      'div',
                      { class: 'cv__tl-track' },
                      this.#openBtn(it.row, 'cv__tl-bar', {
                        style: 'left:' + it.leftPct.toFixed(2) + '%;width:' + it.widthPct.toFixed(2) + '%',
                        title: it.start + (it.end !== it.start ? ' – ' + it.end : ''),
                      }),
                    ),
                  ),
                ),
              ),
            ],
      ),
    );
  }

  #renderBoard(collection, view, rows) {
    const groupBy = this.#groupBy(collection, view);
    if (!groupBy) return this.#empty('Choose a Group by property in Filter & sort.');
    const cardColumns = (view.columns?.length ? view.columns : collection.schema.map((c) => c.name))
      .filter((name) => name !== groupBy && name !== TITLE_COLUMN)
      .slice(0, view.columns?.length ? undefined : 3);
    const groups = groupRows(rows, groupBy, collection);
    this.body.append(
      h(
        'div',
        { class: 'cv__board', 'aria-label': 'Board grouped by ' + groupBy },
        groups.map((group) =>
          h(
            'section',
            {
              class: 'cv__group',
              'data-group': group.value,
              'aria-label': group.label,
            },
            h(
              'h3',
              { class: 'cv__group-title' },
              group.label + ' ',
              h('span', { class: 'muted' }, String(group.rows.length)),
            ),
            group.rows.map((row) =>
              h(
                'article',
                {
                  class: 'cv__card',
                  draggable: 'true',
                  'data-card': row.id,
                  tabindex: '0',
                  'aria-label': row.title + '. Alt+Left or Alt+Right moves it to another ' + groupBy + '.',
                  ondragstart: (e) => {
                    e.dataTransfer.setData('text/plain', row.id);
                    e.dataTransfer.effectAllowed = 'move';
                    this.dragCard = row.id;
                  },
                  ondragend: () => {
                    this.dragCard = null;
                    this.#clearOver();
                  },
                  onkeydown: (e) => {
                    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                    if (!e.altKey || !step || e.target !== e.currentTarget) return;
                    e.preventDefault();
                    const next = groups[groups.indexOf(group) + step];
                    if (!next) return;
                    this.focusCard = row.id;
                    void this.#move(row.id, next.value);
                  },
                },
                this.#openBtn(row, 'cv__card-title'),
                this.#fields(row, cardColumns.map((n) => columnFor(collection, n)).filter(Boolean), true),
                h(
                  'label',
                  { class: 'cv__move' },
                  h('span', { class: 'sr-only' }, 'Move ' + row.title + ' to'),
                  h(
                    'select',
                    {
                      onchange: (e) => void this.#move(row.id, e.target.value),
                    },
                    groups.map((g) => opt(g.value, g.label, group.value)),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  // --- editing -----------------------------------------------------------

  #startEdit(cell) {
    if (this.editing || cell.classList.contains('cv__cell--ro')) return;
    const rowId = cell.closest('[data-row]').dataset.row;
    const name = cell.dataset.col;
    const { collection, rows } = this.state;
    const row = rows.find((r) => r.id === rowId);
    const column = columnFor(collection, name);
    const value = cellValue(row, name);
    if (column.type === 'boolean') {
      void this.#commit(rowId, column, value !== true);
      return;
    }
    let input;
    if (column.type === 'select' || column.type === 'status') {
      const names = [...new Set([...column.options, ...(column.groups || []).flatMap((g) => g.options)])];
      if (value && !names.includes(String(value))) names.push(String(value));
      input = h('select', {}, h('option', { value: '' }), options(names, value == null ? '' : String(value)));
    } else {
      input = h('input', {
        type: column.type === 'date' ? 'date' : column.type === 'number' ? 'number' : 'text',
        step: column.type === 'number' ? 'any' : null,
        value: Array.isArray(value) ? value.map(linkLabel).join(', ') : value == null ? '' : String(value),
      });
    }
    input.className = 'cv__editor';
    input.setAttribute('aria-label', 'Edit ' + name + ' of ' + row.title);
    const original = input.value;
    this.editing = true;
    cell.replaceChildren(input);
    input.focus();
    if (input.select && input.type !== 'date') input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      this.editing = false;
      if (save && input.value !== original) void this.#commit(rowId, column, input.value);
      else void this.render();
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    });
    if (input.tagName === 'SELECT') input.addEventListener('change', () => finish(true));
  }

  async #commit(rowId, column, value) {
    try {
      await setRowCell(this.db, rowId, column, value, {
        flushDrafts: this.host.flushDrafts,
      });
      this.host.refreshEditor?.(rowId);
      this.status.textContent = 'Saved ' + column.name + '.';
    } catch (error) {
      this.status.textContent = error.message;
    }
    await this.render();
  }

  async #move(rowId, value) {
    const { collection, view } = this.state;
    try {
      await moveRowToGroup(
        this.db,
        rowId,
        this.#groupBy(collection, view),
        value === NO_VALUE ? null : value,
        collection,
        {
          flushDrafts: this.host.flushDrafts,
        },
      );
      this.host.refreshEditor?.(rowId);
      this.status.textContent = 'Moved to ' + (value === NO_VALUE ? 'No value' : value) + '.';
    } catch (error) {
      this.status.textContent = error.message;
    }
    await this.render();
    if (this.focusCard) {
      const card = this.body.querySelector('[data-card="' + CSS.escape(this.focusCard) + '"]');
      this.focusCard = null;
      card?.focus();
    }
  }

  async #newRow() {
    this.host.flushDrafts?.();
    const row = await createRow(this.db, this.collectionId, {
      title: 'Untitled',
    });
    this.status.textContent = 'Added ' + row.title + '.';
    await this.render();
    const cell = this.body.querySelector('[data-row="' + CSS.escape(row.id) + '"] .cv__cell');
    if (cell) this.#startEdit(cell);
    else this.#openNote(row.id);
  }

  async #saveView() {
    const { view, collection } = this.state;
    const definition = {
      type: view.type,
      filters: view.filters,
      sorts: view.sorts,
      groupBy: view.groupBy,
      dateBy: view.dateBy,
      endDateBy: view.endDateBy,
      columns: view.columns,
      widths: view.widths,
    };
    try {
      if (view.id) {
        await updateView(this.db, view.id, definition, {
          flushDrafts: this.host.flushDrafts,
        });
        this.status.textContent = 'Saved view ' + view.title + '.';
      } else {
        const name = window.prompt('Name this view', viewLabel(view.type));
        if (!name) return;
        const created = await createView(this.db, collection.id, {
          ...definition,
          title: name.trim() || 'View',
        });
        this.viewId = created.id;
        this.status.textContent = 'Saved view ' + created.title + '.';
      }
      this.draft = null;
    } catch (error) {
      this.status.textContent = error.message;
    }
    await this.render();
  }
}

// --- Notion import dialog -------------------------------------------------

export class NotionImportDialog {
  constructor(db, { onImported = () => {}, announce = () => {} } = {}) {
    this.db = db;
    this.onImported = onImported;
    this.announce = announce;
    this.csv = h('input', {
      type: 'file',
      accept: '.csv,text/csv',
      required: true,
    });
    this.md = h('input', {
      type: 'file',
      accept: '.md,.markdown,text/markdown',
      multiple: true,
    });
    this.name = h('input', {
      type: 'text',
      placeholder: 'Defaults to the CSV file name',
    });
    this.summary = h('div', {
      class: 'cv-import__summary',
      role: 'status',
      'aria-live': 'polite',
    });
    this.overlay = h(
      'div',
      { class: 'modal', id: 'notion-import-overlay', hidden: true },
      h('div', { class: 'modal__backdrop', 'data-close': true }),
      h(
        'div',
        {
          class: 'modal__panel cv-import',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'notion-import-title',
          tabindex: '-1',
        },
        h(
          'header',
          { class: 'modal__header' },
          h(
            'div',
            {},
            h('h2', { class: 'modal__title', id: 'notion-import-title' }, 'Import Notion database'),
            h(
              'p',
              { class: 'muted' },
              'A database CSV export, plus optional exported Markdown pages. Everything stays in this browser.',
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost',
              'data-close': true,
              'aria-label': 'Close import',
            },
            '✕',
          ),
        ),
        h(
          'form',
          { class: 'cv-import__form', onsubmit: (e) => void this.#submit(e) },
          h('label', {}, 'Database CSV', this.csv),
          h('label', {}, 'Markdown pages (optional)', this.md),
          h('label', {}, 'Collection name (optional)', this.name),
          h(
            'div',
            { class: 'cv-import__actions' },
            h('button', { type: 'submit', class: 'btn btn--primary' }, 'Import'),
            h('button', { type: 'button', class: 'btn btn--ghost', 'data-close': true }, 'Cancel'),
          ),
        ),
        this.summary,
      ),
    );
    document.body.append(this.overlay);
    this.modal = new Modal(this.overlay, { initialFocus: () => this.csv });
  }

  show() {
    this.summary.replaceChildren();
    this.modal.open();
  }

  async #submit(event) {
    event.preventDefault();
    const csvFile = this.csv.files[0];
    if (!csvFile) return;
    this.summary.textContent = 'Importing…';
    try {
      const { importNotionDatabase } = niModule;
      const files = await Promise.all(
        [...this.md.files].map(async (file) => ({
          name: file.name,
          text: await file.text(),
        })),
      );
      const result = await importNotionDatabase(this.db, {
        csv: await csvFile.text(),
        files,
        title: this.name.value.trim(),
        source: csvFile.name,
      });
      this.lastResult = result;
      this.summary.replaceChildren(
        h(
          'p',
          {},
          h('strong', {}, result.title),
          ': ' +
            result.created +
            ' created, ' +
            result.updated +
            ' updated, ' +
            result.skipped +
            ' skipped, ' +
            result.bodies +
            ' page bodies, ' +
            result.columns +
            ' columns.',
        ),
        ...(result.warnings.length > 0
          ? [
              h(
                'ul',
                {},
                result.warnings.map((w) => h('li', {}, w)),
              ),
            ]
          : []),
      );
      this.announce('Imported ' + result.title + ': ' + result.created + ' rows created.');
      this.onImported(result);
    } catch (error) {
      this.summary.textContent = 'Import failed: ' + error.message;
    }
  }
}
