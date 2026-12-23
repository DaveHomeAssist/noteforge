// The Filter & sort panel of a Collection view: conditions, any-of groups, formula
// filters, sorting and grouping. `change(fn)` gives fn the view draft and repaints.
import { TITLE_COLUMN, columnFor, filterProblem } from '../utils/collections.js';
import { gbtn, h, ic, opt, options } from './dom.js';

const IS = [
  ['equals', 'is'],
  ['not_equals', 'is not'],
];
const BLANK = [
  ['not_empty', 'is not empty'],
  ['empty', 'is empty'],
];
const TEXT = [...IS, ['contains', 'contains'], ['not_contains', 'does not contain'], ...BLANK];
const NUMBER = [
  ...IS,
  ['gt', 'is more than'],
  ['gte', 'is at least'],
  ['lt', 'is less than'],
  ['lte', 'is at most'],
  ...BLANK,
];
const DATE = [
  ['within', 'is'],
  ['lt', 'is before'],
  ['lte', 'is on or before'],
  ['gt', 'is after'],
  ['gte', 'is on or after'],
  ...BLANK,
];
const KINDS = { number: NUMBER, date: DATE, 'date-range': DATE, 'created-time': DATE, 'edited-time': DATE };
const EVERY = [...TEXT, ...NUMBER, ...DATE];
const PERIODS =
  'today,tomorrow,yesterday,this week,last week,next week,this month,last month,next month,this year,past 7 days,past 30 days,next 7 days,next 30 days'.split(
    ',',
  );
const DAYS = 'today,tomorrow,yesterday,today+7,today-7,today+1m,today-1m'.split(',');

function opsFor(column, current = null) {
  // A computed column can hold numbers or dates, so it offers everything.
  const ops =
    column.type === 'boolean'
      ? IS.slice(0, 1)
      : column.type === 'rollup' || column.type === 'formula'
        ? [...TEXT, ...NUMBER.slice(2, 6), ['within', 'is within']]
        : KINDS[column.type] || TEXT;
  return !current || ops.some(([op]) => op === current) ? ops : [...ops, EVERY.find(([op]) => op === current)];
}

export function renderFilters({ collection, view, change, dirty }) {
  const names = [TITLE_COLUMN, ...collection.schema.map((c) => c.name)];
  const blank = () => {
    const column = collection.schema[0] || columnFor(collection, TITLE_COLUMN);
    return {
      property: column.name === TITLE_COLUMN ? TITLE_COLUMN : column.name,
      op: opsFor(column)[0][0],
      values: [],
    };
  };
  // Filters are found again by their path (indexes) inside the draft, never by reference.
  const at = (draft, path) =>
    path.reduce((list, i) => (Array.isArray(list) ? list : list.any || list.all)[i], draft.filters);
  const inside = (draft, path) => {
    const f = path.length ? at(draft, path) : draft.filters;
    return Array.isArray(f) ? f : f.any || f.all;
  };
  const edit = (path, fn) => change((draft, v) => fn(at(draft, path), v));
  const remove = (path, label = 'Remove filter') =>
    gbtn(
      ic('x'),
      change((draft) => inside(draft, path.slice(0, -1)).splice(path.at(-1), 1)),
      { 'aria-label': label },
    );
  const note = (f) => {
    const problem = filterProblem(f);
    return problem && h('small', { class: 'cv__problem' }, problem);
  };
  const adders = (path) => [
    gbtn(
      '+ Filter',
      change((draft) => inside(draft, path).push(blank())),
      { 'data-k': 'add' + path },
    ),
    path.length < 2 &&
      gbtn(
        '+ Group',
        change((draft) => inside(draft, path).push({ any: [blank(), blank()] })),
        {
          title: 'Rows that match any one of several conditions',
        },
      ),
    !path.length &&
      gbtn(
        '+ Formula',
        change((draft) => draft.filters.push({ formula: '' })),
      ),
  ];

  function condition(f, path) {
    const column = columnFor(collection, f.property);
    const key = path.join('-');
    const list =
      f.op === 'within'
        ? PERIODS
        : KINDS[column.type] === DATE
          ? DAYS
          : [...column.options, ...(column.groups || []).flatMap((g) => g.options)];
    const off = f.op === 'empty' || f.op === 'not_empty';
    const setValue = edit(path, (x, v) => {
      x.values = v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    });
    return h(
      'div',
      { class: 'cv__filter', 'data-filter': key },
      h(
        'select',
        {
          'aria-label': 'Filter property',
          'data-k': 'fp' + key,
          onchange: edit(path, (x, v) => {
            x.property = v;
            const next = columnFor(collection, v);
            if (
              !opsFor(next).some(([op]) => op === x.op) ||
              KINDS[next.type] !== KINDS[column.type] ||
              next.type === 'boolean'
            ) {
              x.op = opsFor(next)[0][0];
              x.values = next.type === 'boolean' ? ['true'] : [];
            }
          }),
        },
        options(names, f.property),
        !names.includes(f.property) && opt(f.property, f.property + ' (missing)', f.property),
      ),
      h(
        'select',
        { 'aria-label': 'Filter condition', 'data-k': 'fo' + key, onchange: edit(path, (x, v) => (x.op = v)) },
        opsFor(column, f.op).map(([op, label]) => opt(op, label, f.op)),
      ),
      column.type === 'boolean'
        ? h(
            'select',
            { 'aria-label': 'Filter value', 'data-k': 'fv' + key, onchange: setValue },
            opt('true', 'Checked', f.values[0]),
            opt('false', 'Not checked', f.values[0]),
          )
        : [
            h('input', {
              type: 'text',
              'aria-label': 'Filter value',
              'data-k': 'fv' + key,
              list: list.length ? 'cv-values-' + key : null,
              placeholder: off
                ? ''
                : f.op === 'within'
                  ? 'this week, or 2026-12-25'
                  : /^[gl]te?$/.test(f.op)
                    ? 'One value'
                    : 'Value, or a, b for any of',
              value: off ? '' : f.values.join(', '),
              disabled: off,
              onchange: setValue,
            }),
            list.length > 0 &&
              h(
                'datalist',
                { id: 'cv-values-' + key },
                list.map((v) => h('option', { value: v })),
              ),
          ],
      remove(path),
      note(f),
    );
  }

  function render(f, i, path) {
    const here = [...path, i];
    const key = here.join('-');
    if ('raw' in f)
      return h('div', { class: 'cv__filter' }, h('span', { class: 'muted' }, 'Another filter'), remove(here), note(f));
    if (f.any || f.all) {
      const mode = f.any ? 'any' : 'all';
      return h(
        'fieldset',
        { class: 'cv__filter-group', 'data-filter': key },
        h(
          'legend',
          {},
          h(
            'select',
            {
              'aria-label': 'Group matches',
              'data-k': 'fg' + key,
              onchange: change((draft, v) => {
                inside(draft, path)[i] = { [v]: f[mode] };
              }),
            },
            opt('any', 'Any of these', mode),
            opt('all', 'All of these', mode),
          ),
          remove(here, 'Remove filter group'),
        ),
        f[mode].map((child, n) => render(child, n, here)),
        h('div', { class: 'cv__filter-actions' }, adders(here)),
      );
    }
    if (typeof f.formula === 'string')
      return h(
        'div',
        { class: 'cv__filter', 'data-filter': key },
        h('span', { class: 'muted' }, 'Formula'),
        h('input', {
          type: 'text',
          class: 'cv__formula',
          'aria-label': 'Filter formula',
          'data-k': 'ff' + key,
          spellcheck: 'false',
          placeholder: 'prop("Quantity") > prop("Minimum")',
          value: f.formula,
          onchange: edit(here, (x, v) => (x.formula = v)),
        }),
        remove(here),
        note(f),
      );
    return condition(f, here);
  }

  return [
    ...view.filters.map((f, i) => render(f, i, [])),
    ...view.sorts.map((s, i) =>
      h(
        'div',
        { class: 'cv__filter', 'data-sort': i },
        h('span', { class: 'muted' }, 'Sort'),
        h(
          'select',
          { 'aria-label': 'Sort property', 'data-k': 'sp' + i, onchange: change((d, v) => (d.sorts[i].property = v)) },
          options(names, s.property),
        ),
        h(
          'select',
          {
            'aria-label': 'Sort direction',
            'data-k': 'sd' + i,
            onchange: change((d, v) => (d.sorts[i].direction = v)),
          },
          opt('asc', 'Ascending', s.direction),
          opt('desc', 'Descending', s.direction),
        ),
        gbtn(
          ic('x'),
          change((d) => d.sorts.splice(i, 1)),
          { 'aria-label': 'Remove sort' },
        ),
      ),
    ),
    h(
      'div',
      { class: 'cv__filter-actions' },
      adders([]),
      gbtn(
        '+ Sort',
        change((d) => d.sorts.push({ property: TITLE_COLUMN, direction: 'asc' })),
        { 'data-k': 'add-sort' },
      ),
      h(
        'label',
        {},
        'Group by ',
        h(
          'select',
          {
            'data-k': 'group',
            onchange: change((d, v) => {
              d.groupBy = v || null;
              d.collapsed = [];
            }),
          },
          h('option', { value: '' }, view.type === 'board' ? 'Default' : 'None'),
          options(
            collection.schema.map((c) => c.name),
            view.groupBy ?? '',
          ),
        ),
      ),
      dirty && h('span', { class: 'muted' }, 'Unsaved view changes'),
    ),
  ];
}
