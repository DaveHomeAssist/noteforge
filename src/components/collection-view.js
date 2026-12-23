// Collections main-area view: saved Table, Board, List, Gallery, Calendar and Timeline
// views over a collection's child notes. Lazy chunk: loaded only when a collection is
// opened. Computed columns come live from src/core/collection-engine.js.

import css from './collection-view.css?inline';

if (!document.getElementById('cv-css')) {
  const st = document.createElement('style');
  st.id = 'cv-css';
  st.textContent = css;
  document.head.append(st);
}

import {
  CellError,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  NO_VALUE,
  TITLE_COLUMN,
  VIEW_TYPES,
  VIRTUAL_THRESHOLD,
  applyView,
  calendarMonth,
  canMoveGroup,
  cardColumns,
  cellValue,
  collectionMembers,
  columnFor,
  createRow,
  createTemplate,
  createView,
  dateColumns,
  groupRows,
  isComputed,
  isEmptyValue,
  linkLabel,
  listCollections,
  moveRowToGroup,
  readCollection,
  reorderColumns,
  rowDefaults,
  setRowCell,
  shiftColumn,
  text,
  timelineLayout,
  updateView,
  virtualWindow,
  visibleColumns,
} from '../utils/collections.js';
import { localDateKey } from '../utils/local-date.js';
import { askName, editColumn, pickRelated } from './collection-dialogs.js';
import { renderFilters } from './collection-filters.js';
import { gbtn, h, ic, opt, options } from './dom.js';
import { MainViewHost, createMainViewSection } from './main-view.js';

const viewLabel = (t) => t[0].toUpperCase() + t.slice(1);
const VIEW_ICONS = {
  table: 'table',
  board: 'folder-kanban',
  list: 'list',
  gallery: 'image',
  calendar: 'calendar',
  timeline: 'chart-gantt',
};
const WEEKDAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const ALL_ROWS = {
  id: null,
  title: 'All rows',
  type: 'table',
  filters: [],
  sorts: [],
  groupBy: null,
  dateBy: null,
  endDateBy: null,
  columns: null,
  hidden: null,
  collapsed: [],
  template: null,
  widths: {},
};

function valueNodes(value, column) {
  if (value instanceof CellError) return [h('span', { class: 'cv__problem', title: value.message }, value.message)];
  if (typeof value === 'boolean') return value ? [ic('check'), h('span', { class: 'sr-only' }, 'Checked')] : [];
  if (Array.isArray(value)) return value.map((entry) => h('span', { class: 'cv-chip' }, linkLabel(entry)));
  if (isEmptyValue(value)) return [];
  if (column.type === 'select' || column.type === 'status')
    return [h('span', { class: 'cv-chip cv-chip--' + column.type }, String(value))];
  if (typeof value === 'number' && column.rollup?.aggregation.startsWith('percent')) return [value + '%'];
  if (column.type === 'url' && /^https?:\/\//i.test(String(value)))
    return [
      h('a', { href: value, target: '_blank', rel: 'noopener noreferrer', 'data-external': true }, String(value)),
    ];
  return [text(value)];
}

export class CollectionView {
  constructor(db, host, engine) {
    this.db = db;
    this.engine = engine;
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
            ic('x'),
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
    this.focusNext = null; // selector to focus after the next render
    this.menuOpen = null;
    this.token = 0;
    db.subscribe(() => {
      if (this.open && !this.editing) void this.render();
    });
    const closeMenu = () => {
      const menu = this.section.querySelector('.cv__menu[open]');
      this.menuOpen = null;
      if (menu) menu.open = false;
      return menu;
    };
    document.addEventListener('pointerdown', (e) => {
      if (this.menuOpen && !e.target.closest?.('.cv__menu, .modal')) closeMenu();
    });
    this.toolbar.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.menuOpen) return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu()?.querySelector('summary').focus();
    });
    const over = (e) => {
      const group = this.dragCard && e.target.closest('[data-group]');
      if (!group) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (group.classList.contains('cv__group--over')) return;
      this.#clearOver();
      group.classList.add('cv__group--over');
    };
    this.body.addEventListener('dragenter', over);
    this.body.addEventListener('dragover', over);
    this.body.addEventListener('dragleave', (e) => {
      const group = e.target.closest?.('[data-group]');
      if (group && e.relatedTarget && !group.contains(e.relatedTarget)) group.classList.remove('cv__group--over');
    });
    this.body.addEventListener('drop', (e) => {
      const group = e.target.closest('[data-group]');
      const card = this.dragCard;
      this.dragCard = null;
      this.#clearOver();
      if (group && card) {
        e.preventDefault();
        void this.#move(card.id, group.dataset.group, card.from);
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
    this.editing = false;
    this.host.flushDrafts?.();
    this.host$.open();
    await this.render();
  }

  async render() {
    // An open editor or a card in the hand would be thrown away. They render when they finish.
    if (this.editing || this.dragCard || this.dragColumn) return;
    const token = ++this.token;
    const collection = this.collectionId ? await readCollection(this.db.getNote(this.collectionId)) : null;
    if (token !== this.token) return;
    if (!collection) return this.#renderIndex();
    const { rows, views, templates } = await collectionMembers(this.db, collection.id, this.engine);
    const collections = await listCollections(this.db);
    if (token !== this.token || this.editing || this.dragCard || this.dragColumn) return;
    const saved = views.find((view) => view.id === this.viewId) || ALL_ROWS;
    const view = { ...saved, ...(this.draft || {}) };
    this.state = { collection, rows, view, templates };
    const shown = applyView(rows, view, collection);
    const groupBy = view.type === 'board' ? this.#groupBy(collection, view) : view.groupBy;
    const columns = view.type === 'table' ? visibleColumns(collection, view) : cardColumns(collection, view, groupBy);
    const groups = groupBy ? groupRows(shown, groupBy, collection) : null;
    this.title.textContent = collection.title;
    this.subtitle.textContent = shown.length + ' of ' + rows.length + ' rows · ' + view.title;
    const target = this.focusNext || this.#focusKey();
    const stay = !this.focusNext;
    this.focusNext = null;
    this.toolbar.replaceChildren(...this.#toolbar(collection, view, views, collections, columns, groupBy));
    this.filtersEl.hidden = !this.showFilters;
    this.filtersEl.replaceChildren(
      ...(this.showFilters
        ? renderFilters({ collection, view, change: (fn) => this.#change(fn), dirty: Boolean(this.draft) })
        : []),
    );
    // Drawing the same view again, after an edit or a change elsewhere, keeps the reader's place.
    const key = collection.id + ' ' + saved.id + ' ' + view.type;
    const scrollers = () => [this.body, this.body.firstElementChild, this.body.querySelector('.cv__scroll')];
    const at = key === this.painted ? scrollers().map((el) => [el?.scrollLeft, el?.scrollTop]) : [];
    this.whole = Boolean(this.painted === key && (target || at.some(([, top]) => top)));
    this.painted = key;
    this.body.replaceChildren();
    const cols = columns.filter((n) => n !== TITLE_COLUMN).map((n) => columnFor(collection, n));
    const paint = {
      table: () => this.#renderTable(collection, view, shown, columns, groups),
      board: () => this.#renderBoard(collection, view, groups, cols, groupBy),
      list: () => this.#sections(shown, groups, view, (list) => this.#list(list, cols)),
      gallery: () => this.#sections(shown, groups, view, (list) => this.#gallery(list, cols)),
      calendar: () => this.#renderCalendar(collection, view, shown, cols, groups),
      timeline: () => this.#renderTimeline(collection, view, shown, cols, groups),
    };
    paint[view.type]();
    for (const [i, el] of scrollers().entries()) if (el && at[i]?.[1] != null) el.scrollTo(...at[i]);
    if (target) this.section.querySelector(target)?.focus({ preventScroll: stay });
  }

  /** A selector that finds the focused control again after everything is drawn anew. */
  #focusKey() {
    const el = this.section.contains(document.activeElement) ? document.activeElement : null;
    const is = (name, value) => '[' + name + '="' + CSS.escape(value) + '"]';
    if (el?.dataset.k) return is('data-k', el.dataset.k);
    if (el?.dataset.card) return is('data-card', el.dataset.card);
    if (el?.dataset.col)
      return is('data-row', el.closest('[data-row]').dataset.row) + ' ' + is('data-col', el.dataset.col);
    return null;
  }

  /** An event handler that edits the unsaved view and repaints. */
  #change(fn) {
    return (e) => {
      fn(this.#draftView(), e?.target?.value);
      void this.render();
    };
  }

  #pick(id, viewId) {
    this.collectionId = id;
    this.viewId = viewId;
    this.draft = null;
    void this.render();
  }

  /** A drop-down panel that stays open while its contents repaint. */
  #menu(name, label, items, props) {
    return h(
      'details',
      {
        class: 'cv__menu',
        'data-menu': name,
        open: this.menuOpen === name,
        ontoggle: (e) => {
          if (e.target.open) this.menuOpen = name;
          else if (this.menuOpen === name && e.target.isConnected) this.menuOpen = null;
        },
      },
      h('summary', { class: 'btn btn--ghost', 'data-k': 'menu-' + name, ...props }, label),
      h('div', { class: 'cv__menu-list' }, items),
    );
  }

  /** A menu entry: it closes the menu, then acts. */
  #item(label, run, props) {
    return gbtn(
      label,
      (e) => {
        this.menuOpen = null;
        const menu = e.target.closest('details');
        if (menu) menu.open = false;
        void run();
      },
      props,
    );
  }

  #toolbar(collection, view, views, collections, columns, groupBy) {
    const count = view.filters.length + view.sorts.length + (view.groupBy ? 1 : 0);
    return [
      h(
        'label',
        { class: 'cv__pick' },
        'Collection ',
        h(
          'select',
          { 'data-k': 'collection', onchange: (e) => this.#pick(e.target.value, null) },
          collections.map((c) => opt(c.id, c.title, collection.id)),
        ),
      ),
      h(
        'div',
        { class: 'cv__tabs', role: 'group', 'aria-label': 'Saved views' },
        [ALL_ROWS, ...views].map((v) =>
          h(
            'button',
            {
              type: 'button',
              class: 'cv__tab',
              'data-k': 'tab-' + v.id,
              'aria-pressed': String(v.id === view.id),
              onclick: () => this.#pick(collection.id, v.id),
            },
            ic(VIEW_ICONS[v.type]),
            v.title,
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
            'data-k': 'type',
            onchange: this.#change((d, v) => (d.type = v)),
          },
          VIEW_TYPES.map((t) => opt(t, viewLabel(t), view.type)),
        ),
        gbtn(
          'Filter & sort' + (count ? ' (' + count + ')' : ''),
          () => {
            this.showFilters = !this.showFilters;
            void this.render();
          },
          { 'aria-expanded': String(this.showFilters), 'data-k': 'filters' },
        ),
        this.#propertiesMenu(collection, columns, groupBy),
        gbtn(view.id ? 'Save view' : 'Save as view', () => void this.#saveView(), { 'data-k': 'save' }),
        this.#menu(
          'more',
          ic('ellipsis'),
          [
            this.#item('Structure Health', () => this.host.openHealth(collection.id)),
            this.#item('New collection', () => this.host.newCollection()),
            this.#item('Import Notion database', () => this.host.importNotion()),
            this.#item('Import Obsidian .base', () => this.host.importBase(collection.id)),
            this.#item('Export as Obsidian .base', () => this.host.exportBase(collection.id)),
            this.#item('Open the collection note', () => this.#openNote(collection.id)),
            view.id && this.#item('Open the view note', () => this.#openNote(view.id)),
          ],
          { 'aria-label': 'More collection actions' },
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--primary', 'data-k': 'new', onclick: () => void this.#newRow() },
          '+ New row',
        ),
        this.#templatesMenu(collection, view),
      ),
    ];
  }

  #templatesMenu(collection, view) {
    const { templates } = this.state;
    const chosen = view.template ? this.db.resolveTitle(view.template)?.id : null;
    return this.#menu(
      'templates',
      ic('chevron-down'),
      [
        h('strong', {}, 'Templates'),
        !templates.length && h('p', { class: 'muted' }, 'A template fills in properties and text for a new row.'),
        templates.map((t) =>
          h(
            'div',
            { class: 'cv__menu-row' },
            this.#item(t.title, () => this.#newRow(t.id), { 'aria-label': 'New row from ' + t.title }),
            gbtn(
              ic('check'),
              this.#change((d) => (d.template = t.id === chosen ? null : t.title)),
              {
                'aria-pressed': String(t.id === chosen),
                'aria-label': 'Use ' + t.title + ' for new rows in this view',
                title: 'Default in this view',
                'data-k': 'tpl-' + t.id,
              },
            ),
            this.#item(ic('notebook-pen'), () => this.#openNote(t.id), { 'aria-label': 'Edit ' + t.title }),
          ),
        ),
        chosen && this.#item('Blank row', () => this.#newRow(null)),
        this.#item('+ New template', async () => {
          const name = await askName('New template', collection.title + ' template');
          if (name) this.#openNote((await createTemplate(this.db, collection.id, name)).id);
        }),
      ],
      { 'aria-label': 'Row templates' },
    );
  }

  #propertiesMenu(collection, columns, groupBy) {
    const names = collection.schema.map((c) => c.name);
    const shown = columns.filter((n) => names.includes(n));
    const set = (next) =>
      this.#change((d) => {
        d.columns = next.length && next.join('\n') !== names.join('\n') ? next : null;
        d.hidden = names.filter((n) => !next.includes(n));
      });
    const toggle = (name, on) => {
      if (!on) return shown.filter((n) => n !== name);
      // A property comes back where the collection lists it.
      const before = shown.findIndex((n) => names.indexOf(n) > names.indexOf(name));
      return shown.toSpliced(before < 0 ? shown.length : before, 0, name);
    };
    return this.#menu('properties', 'Properties (' + shown.length + '/' + names.length + ')', [
      names.length > 1 &&
        h(
          'div',
          { class: 'cv__menu-row' },
          gbtn('Show all', set(names), { 'data-k': 'show-all' }),
          gbtn('Hide all', set([]), { 'data-k': 'hide-all' }),
        ),
      collection.schema.map((c) =>
        h(
          'div',
          { class: 'cv__menu-row' },
          h(
            'label',
            {},
            h('input', {
              type: 'checkbox',
              checked: shown.includes(c.name),
              'data-k': 'show-' + c.name,
              onchange: (e) => set(toggle(c.name, e.target.checked))(),
            }),
            ' ' + c.name,
            c.name === groupBy && h('span', { class: 'muted' }, ' (group)'),
          ),
          this.#item(ic('settings'), () => this.#editColumn(c), { 'aria-label': 'Edit ' + c.name }),
        ),
      ),
      this.#item('+ New property', () => this.#editColumn(null)),
    ]);
  }

  async #editColumn(column) {
    const { collection, rows } = this.state;
    this.host.flushDrafts?.();
    this.editing = true;
    const saved = await editColumn(this.db, this.engine, collection, column, rows[0], this.host.flushDrafts);
    this.editing = false;
    if (saved) {
      // A rename rewrote the saved view, so an unsaved copy would bring the old name back.
      if (column) this.draft = null;
      this.status.textContent = 'Saved the properties of ' + collection.title + '.';
    }
    await this.render();
  }

  async #renderIndex() {
    const token = this.token;
    const collections = await listCollections(this.db);
    if (token !== this.token) return;
    this.title.textContent = 'Collections';
    this.subtitle.textContent = collections.length + (collections.length === 1 ? ' collection' : ' collections');
    this.filtersEl.hidden = true;
    this.state = null;
    this.toolbar.replaceChildren(
      h(
        'button',
        { type: 'button', class: 'btn btn--primary', onclick: () => this.host.newCollection() },
        '+ New collection',
      ),
      gbtn('Import Notion database', () => this.host.importNotion()),
      gbtn('Import Obsidian .base', () => this.host.importBase(null)),
      gbtn('Structure Health', () => this.host.openHealth(null)),
    );
    this.body.replaceChildren(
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
                  { type: 'button', class: 'cv__index-item', onclick: () => this.#pick(c.id, null) },
                  h('strong', {}, c.title),
                  h(
                    'span',
                    { class: 'muted' },
                    c.schema.length + ' properties · ' + this.db.childrenOf(c.id).length + ' notes',
                  ),
                ),
              ),
            ),
          )
        : h(
            'p',
            { class: 'muted cv__empty' },
            'A collection is a note whose child notes share properties. See them as a table, board, list, gallery, calendar or timeline.',
          ),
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
      hidden: view.hidden ? [...view.hidden] : null,
      collapsed: [...view.collapsed],
      template: view.template,
      widths: { ...(view.widths || {}) },
    };
    return this.draft;
  }

  #openNote(id) {
    this.host$.close();
    this.host.openNote(id);
  }

  #renderTable(collection, view, rows, columns, groups) {
    const closed = new Set(view.collapsed);
    // Group headings are rows too, so a long grouped table scrolls the same way.
    const entries = groups
      ? groups.flatMap((group) => [{ group }, ...(closed.has(group.value) ? [] : group.rows.map((row) => ({ row })))])
      : rows.map((row) => ({ row }));
    const rowEl = (entry) =>
      entry.row
        ? this.#rowEl(collection, columns, entry.row)
        : h(
            'tr',
            { class: 'cv__group-row', 'data-group-row': entry.group.value },
            h('td', { colspan: columns.length + 1 }, this.#groupHead(entry.group, view)),
          );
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
                name,
                sort && ic(sort.direction === 'desc' ? 'arrow-down' : 'arrow-up'),
              ),
              h('span', {
                class: 'cv__resize',
                role: 'separator',
                'aria-orientation': 'vertical',
                tabindex: '0',
                'aria-label': 'Resize ' + name + ' column',
                'aria-valuemin': MIN_COLUMN_WIDTH,
                'aria-valuemax': MAX_COLUMN_WIDTH,
                'aria-valuenow': view.widths?.[name] ?? 160,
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
          ? entries.slice(0, entries.length > VIRTUAL_THRESHOLD ? 60 : undefined).map(rowEl)
          : h(
              'tr',
              {},
              h(
                'td',
                { colspan: columns.length + 1, class: 'muted' },
                view.filters.length ? 'No rows match this view.' : 'No rows yet.',
              ),
            ),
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
    if (entries.length > VIRTUAL_THRESHOLD) this.#virtualize(scroll, table, columns, entries, rowEl);
  }

  /** A group heading that folds its rows away. */
  #groupHead(group, view) {
    const closed = view.collapsed.includes(group.value);
    return h(
      'button',
      {
        type: 'button',
        class: 'cv__group-toggle',
        'aria-expanded': String(!closed),
        'data-k': 'group-' + group.value,
        onclick: this.#change((d) => {
          d.collapsed = closed ? d.collapsed.filter((v) => v !== group.value) : [...d.collapsed, group.value];
        }),
      },
      ic(closed ? 'chevron-right' : 'chevron-down'),
      group.label + ' ',
      h('span', { class: 'muted' }, String(group.rows.length)),
    );
  }

  /** Rows under their group headings, or all together when nothing groups them. */
  #sections(rows, groups, view, paint) {
    if (!rows.length) return this.#empty('No rows match this view.');
    if (!groups) return this.body.append(paint(rows));
    this.body.append(
      ...groups.map((group) =>
        h(
          'section',
          { class: 'cv__section', 'data-section': group.value, 'aria-label': group.label },
          h('h3', {}, this.#groupHead(group, view)),
          !view.collapsed.includes(group.value) && group.rows.length > 0 && paint(group.rows),
        ),
      ),
    );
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
          ic('arrow-right'),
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
          isComputed(column) &&
            !this.engine.isLive(column, collection) &&
            h('span', { class: 'cv__computed', title: 'The last value from Notion. It does not update.' }, ' ƒ'),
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
    const draft = this.#draftView();
    draft.hidden ??= this.state.collection.schema.map((c) => c.name).filter((n) => !shown.includes(n));
    draft.columns = next;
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
    const head = table?.querySelector('th[data-head="' + CSS.escape(name) + '"] .cv__resize');
    head?.setAttribute('aria-valuenow', width);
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

  #virtualize(scroll, table, columns, entries, rowEl) {
    const tbody = table.querySelector('tbody');
    let rowHeight = 0;
    let last = '';
    const paint = () => {
      if (!rowHeight) {
        const first = tbody.querySelector('tr[data-row]') || tbody.querySelector('tr');
        rowHeight = first ? first.getBoundingClientRect().height : 0;
        if (!rowHeight) return;
      }
      const head = table.tHead?.getBoundingClientRect().height || 0;
      const w = virtualWindow(entries.length, scroll.scrollTop - head, scroll.clientHeight - head, rowHeight);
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
        ...[spacer(w.top), ...entries.slice(w.start, w.end).map(rowEl), spacer(w.bottom)].filter(Boolean),
      );
    };
    scroll.dataset.virtual = String(entries.length);
    table.setAttribute('aria-rowcount', String(entries.length + 1));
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

  /** Fill a long list in pieces: what fits a screen now, the rest right after it is shown. */
  #fill(el, items, make, first = 40) {
    const token = this.token;
    const add = (from, to) => el.append(...items.slice(from, to).map(make));
    const more = (at) =>
      setTimeout(() => {
        if (token !== this.token || at >= items.length) return;
        add(at, at + 60);
        more(at + 60);
      });
    const now = this.whole ? items.length : first;
    add(0, now);
    more(now);
    return el;
  }

  #list(rows, cols) {
    return this.#fill(h('div', { class: 'cv__list', role: 'list' }), rows, (row) =>
      h(
        'div',
        { class: 'cv__list-row', role: 'listitem', 'data-row': row.id },
        this.#openBtn(row, 'cv__card-title'),
        h('span', { class: 'cv__list-props' }, this.#fields(row, cols, false)),
      ),
    );
  }

  #gallery(rows, cols) {
    return this.#fill(
      h('div', { class: 'cv__gallery' }),
      rows,
      (row) => {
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
      },
      24,
    );
  }

  #dateProp(collection, view) {
    const cols = dateColumns(collection);
    const prop = cols.includes(view.dateBy) ? view.dateBy : cols[0] || null;
    if (!prop) this.#empty('Add a date property first, from the Properties menu.');
    return { cols, prop };
  }

  /** Calendar and timeline entries by group: which rows show, their group's name, and the headings. */
  #grouped(rows, groups, view) {
    if (!groups) return { rows, labels: new Map(), bar: null };
    const labels = new Map();
    const open = groups.filter((g) => !view.collapsed.includes(g.value));
    for (const group of open)
      for (const row of group.rows) labels.set(row.id, [...(labels.get(row.id) || []), group.label]);
    return {
      rows: [...new Set(open.flatMap((g) => g.rows))],
      labels,
      bar: h(
        'div',
        { class: 'cv__group-bar', role: 'group', 'aria-label': 'Groups' },
        groups.map((g) => this.#groupHead(g, view)),
      ),
    };
  }

  #renderCalendar(collection, view, allRows, fields, groups) {
    const { rows, labels, bar } = this.#grouped(allRows, groups, view);
    const { cols, prop } = this.#dateProp(collection, view);
    if (!prop) return;
    const now = new Date();
    const today = localDateKey();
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
          gbtn(ic('chevron-left'), go(cur.year, cur.month - 1), {
            'aria-label': 'Previous month',
          }),
          gbtn('Today', go(now.getFullYear(), now.getMonth())),
          gbtn(ic('chevron-right'), go(cur.year, cur.month + 1), {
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
        bar,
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
              cell.rows.map((r) =>
                h(
                  'div',
                  { class: 'cv__cal-entry', 'data-row': r.id },
                  this.#openBtn(r, 'cv__cal-item'),
                  labels.has(r.id) && h('small', { class: 'muted' }, labels.get(r.id).join(', ')),
                  this.#fields(r, fields, false),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  #renderTimeline(collection, view, allRows, fields, groups) {
    const { rows, bar } = this.#grouped(allRows, groups, view);
    const { cols, prop } = this.#dateProp(collection, view);
    if (!prop) return;
    const endProp = cols.includes(view.endDateBy)
      ? view.endDateBy
      : cols.find((c) => c !== prop && /end|due/i.test(c)) || null;
    const tl = timelineLayout(rows, prop, endProp);
    const lane = (it) =>
      h(
        'div',
        { class: 'cv__tl-row', 'data-row': it.row.id },
        h(
          'div',
          {},
          this.#openBtn(it.row, 'cv__card-title'),
          h('span', { class: 'cv__list-props' }, this.#fields(it.row, fields, false)),
        ),
        h(
          'div',
          { class: 'cv__tl-track' },
          this.#openBtn(it.row, 'cv__tl-bar', {
            style: 'left:min(' + it.leftPct.toFixed(2) + '%, 100% - 12px);width:' + it.widthPct.toFixed(2) + '%',
            title: it.start + (it.end !== it.start ? ' to ' + it.end : ''),
          }),
        ),
      );
    // Every group shares one time axis, so bars line up across groups.
    const lanes = (items) => {
      if (!groups) return items.map(lane);
      const byRow = new Map(items.map((it) => [it.row, it]));
      return groups
        .filter((g) => !view.collapsed.includes(g.value) && g.rows.some((row) => byRow.has(row)))
        .map((g) => [
          h('h3', { class: 'cv__tl-group' }, g.label),
          g.rows
            .map((row) => byRow.get(row))
            .filter(Boolean)
            .sort((a, b) => a.leftPct - b.leftPct)
            .map(lane),
        ]);
    };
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
          tl.min && h('span', { class: 'muted' }, tl.min + ' to ' + tl.max),
          this.#unsched(tl.unscheduled),
        ),
        !groups ? null : bar,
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
              h('div', { class: 'cv__tl-rows' }, lanes(tl.items)),
            ],
      ),
    );
  }

  #renderBoard(collection, view, groups, fields, groupBy) {
    if (!groups) return this.#empty('Choose a Group by property in Filter & sort.');
    const movable = canMoveGroup(columnFor(collection, groupBy));
    const closed = (group) => view.collapsed.includes(group.value);
    this.body.append(
      h(
        'div',
        { class: 'cv__board', role: 'group', 'aria-label': 'Board grouped by ' + groupBy },
        groups.map((group) =>
          this.#fill(
            h(
              'section',
              {
                class: 'cv__group' + (closed(group) ? ' cv__group--closed' : ''),
                'data-group': movable ? group.value : null,
                'aria-label': group.label,
              },
              h('h3', { class: 'cv__group-title' }, this.#groupHead(group, view)),
            ),
            closed(group) ? [] : group.rows,
            (row) =>
              h(
                'article',
                {
                  class: 'cv__card',
                  draggable: movable ? 'true' : null,
                  'data-card': row.id,
                  tabindex: '0',
                  'aria-label':
                    row.title + (movable ? '. Alt+Left or Alt+Right moves it to another ' + groupBy + '.' : ''),
                  ondragstart: (e) => {
                    e.dataTransfer.setData('text/plain', row.id);
                    e.dataTransfer.effectAllowed = 'move';
                    this.dragCard = { id: row.id, from: group.value };
                  },
                  ondragend: () => {
                    // A drop has already taken it. Letting go elsewhere shows what changed meanwhile.
                    if (this.dragCard) setTimeout(() => this.render());
                    this.dragCard = null;
                    this.#clearOver();
                  },
                  onkeydown: (e) => {
                    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                    if (!movable || !e.altKey || !step || e.target !== e.currentTarget) return;
                    e.preventDefault();
                    const next = groups[groups.indexOf(group) + step];
                    if (!next) return;
                    this.focusNext = '[data-card="' + CSS.escape(row.id) + '"]';
                    void this.#move(row.id, next.value, group.value);
                  },
                },
                this.#openBtn(row, 'cv__card-title'),
                this.#fields(row, fields, true),
                movable &&
                  h(
                    'label',
                    { class: 'cv__move' },
                    h('span', { class: 'sr-only' }, 'Move ' + row.title + ' to'),
                    h(
                      'select',
                      { onchange: (e) => void this.#move(row.id, e.target.value, group.value) },
                      groups.map((g) => opt(g.value, g.label, group.value)),
                    ),
                  ),
              ),
            12,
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
    const again = '[data-row="' + CSS.escape(rowId) + '"] [data-col="' + CSS.escape(name) + '"]';
    if (column.type === 'relation') {
      this.editing = true;
      void pickRelated(this.db, row, column, value).then((links) => {
        this.editing = false;
        this.focusNext = again;
        if (links) void this.#commit(rowId, column, links);
        else void this.render();
      });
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
    const finish = (save, stay = false) => {
      if (done) return;
      done = true;
      this.editing = false;
      if (stay) this.focusNext = again;
      if (save && input.value !== original) void this.#commit(rowId, column, input.value);
      else void this.render();
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation(); // the cell would open again
        finish(true, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false, true);
      }
    });
    if (input.tagName === 'SELECT') input.addEventListener('change', () => finish(true, true));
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

  async #move(rowId, value, from) {
    if (value === from) return;
    const { collection, view } = this.state;
    try {
      await moveRowToGroup(this.db, rowId, this.#groupBy(collection, view), value, collection, {
        from,
        flushDrafts: this.host.flushDrafts,
      });
      this.host.refreshEditor?.(rowId);
      this.status.textContent = 'Moved to ' + (value === NO_VALUE ? 'No value' : value) + '.';
    } catch (error) {
      this.status.textContent = error.message;
    }
    await this.render();
  }

  /** Add a row. Without a template named here, the view's own default template is used. */
  async #newRow(templateId = undefined) {
    this.host.flushDrafts?.();
    const { collection, view, templates } = this.state;
    const usual = view.template && this.db.resolveTitle(view.template)?.id;
    const template = templateId === undefined ? usual : templateId;
    let row;
    try {
      row = await createRow(this.db, collection.id, {
        fields: rowDefaults(view, collection),
        templateId: templates.some((t) => t.id === template) ? template : null,
      });
    } catch (error) {
      this.status.textContent = error.message;
      return;
    }
    await this.render();
    this.status.textContent = 'Added ' + row.title + '.';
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
      hidden: view.hidden,
      collapsed: view.collapsed,
      template: view.template,
      widths: view.widths,
    };
    try {
      if (view.id) {
        await updateView(this.db, view.id, definition, {
          flushDrafts: this.host.flushDrafts,
        });
        this.status.textContent = 'Saved view ' + view.title + '.';
      } else {
        const name = await askName('Save this view', viewLabel(view.type));
        if (!name) return;
        const created = await createView(this.db, collection.id, {
          ...definition,
          title: name,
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
