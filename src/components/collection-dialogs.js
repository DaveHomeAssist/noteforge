// Dialogs for Collections: add or edit a property, choose related rows, name something.
import {
  COLUMN_TYPES,
  TITLE_COLUMN,
  cellValue,
  formulaValue,
  linkLabel,
  listCollections,
  removeColumn,
  renameColumn,
  saveColumn,
  text,
} from '../utils/collections.js';
import { AGGREGATION_NAMES, aggregationName } from '../core/collection-engine.js';
import { FORMULA_FUNCTIONS, formulaProperties, parseFormula, runFormula } from '../utils/formula.js';
import { field, gbtn, h, ic, opt, options } from './dom.js';
import { Modal } from './modal.js';

let serial = 0;

/**
 * A one-off dialog around a form. `save` may throw to keep it open with the message shown.
 * Resolves with what `save` returned, or null when dismissed.
 */
export function formDialog({ title, note = '', body, saveLabel = 'Save', extra = null, save, focus }) {
  return new Promise((resolve) => {
    const id = 'cv-dialog-' + ++serial;
    const status = h('p', { class: 'cv-dialog__status', role: 'status', 'aria-live': 'polite' });
    let result = null;
    const run = async (action) => {
      try {
        result = (await action()) ?? true;
        modal.close();
      } catch (error) {
        status.textContent = error.message;
      }
    };
    const overlay = h(
      'div',
      { class: 'modal', hidden: true },
      h('div', { class: 'modal__backdrop', 'data-close': true }),
      h(
        'form',
        {
          class: 'modal__panel cv-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': id,
          tabindex: '-1',
          onsubmit: (e) => {
            e.preventDefault();
            void run(save);
          },
        },
        h(
          'header',
          { class: 'modal__header' },
          h('div', {}, h('h2', { class: 'modal__title', id }, title), note && h('p', { class: 'muted' }, note)),
          gbtn(ic('x'), null, { 'data-close': true, 'aria-label': 'Close' }),
        ),
        h('div', { class: 'cv-dialog__body' }, body),
        status,
        h(
          'footer',
          { class: 'cv-dialog__footer' },
          extra && gbtn(extra.label, () => void run(extra.run)),
          h('span', { class: 'cv-dialog__gap' }),
          gbtn('Cancel', null, { 'data-close': true }),
          h('button', { type: 'submit', class: 'btn btn--primary' }, saveLabel),
        ),
      ),
    );
    document.body.append(overlay);
    const modal = new Modal(overlay, { initialFocus: focus });
    const close = modal.close.bind(modal);
    modal.close = () => {
      if (!modal.isOpen) return;
      close();
      overlay.remove();
      resolve(result);
    };
    modal.open();
  });
}

/** Ask for one name. */
export async function askName(title, value, label = 'Name') {
  const input = h('input', { type: 'text', value, maxlength: '120', required: true });
  return formDialog({ title, body: field(label, input), focus: input, save: () => input.value.trim() || null });
}

const TYPE_LABELS = {
  'multi-select': 'Multi-select',
  'date-range': 'Date range',
  boolean: 'Checkbox',
  url: 'URL',
  'created-time': 'Created date',
  'edited-time': 'Last edited date',
};
const words = (name) => name[0].toUpperCase() + name.slice(1).replace(/_/g, ' ');
const typeLabel = (t) => TYPE_LABELS[t] || words(t);

/** Add a property (column null) or edit one. Returns true when something was saved. */
export async function editColumn(db, engine, collection, column, sampleRow, flushDrafts) {
  const others = await listCollections(db);
  const relations = collection.schema.filter((c) => c.type === 'relation' && c.name !== column?.name);
  const targetOf = (name) => {
    const target = collection.schema.find((c) => c.name === name)?.target;
    const note = target && db.resolveTitle(linkLabel(target));
    return note && others.find((c) => c.id === note.id);
  };
  const name = h('input', { type: 'text', value: column?.name ?? '', maxlength: '120', required: true });
  const type = h(
    'select',
    {},
    COLUMN_TYPES.map((t) => opt(t, typeLabel(t), column?.type ?? 'text')),
  );
  const choices = h('input', {
    type: 'text',
    value: (column?.options ?? []).join(', '),
    placeholder: 'To do, Doing, Done',
  });
  const currentTarget = column?.target && db.resolveTitle(linkLabel(column.target))?.id;
  const target = h(
    'select',
    {},
    h('option', { value: '' }, 'Any note'),
    others.map((c) => opt(c.id, c.title, currentTarget ?? '')),
  );
  const direction = h('select', {});
  const both = h('input', { type: 'checkbox' });
  const bothField = h('label', { class: 'cv-check' }, both, ' Show these links on the other side too');
  const relation = h(
    'select',
    {},
    options(
      relations.map((c) => c.name),
      column?.rollup?.relation,
    ),
  );
  const property = h('select', {});
  const aggregation = h(
    'select',
    {},
    AGGREGATION_NAMES.map((a) => opt(a, words(a), aggregationName(column?.rollup?.aggregation) ?? 'show_original')),
  );
  const formula = h('textarea', { rows: '3', spellcheck: 'false', 'aria-describedby': 'cv-formula-result' });
  formula.value = column?.formula?.startsWith('notion:') ? '' : (column?.formula ?? '');
  const outcome = h('p', { id: 'cv-formula-result', class: 'muted', role: 'status' });

  const groups = {
    options: field('Options, separated by commas', choices),
    relation: h(
      'div',
      { class: 'cv-dialog__group' },
      field('Links to', target),
      field('Links are kept', direction),
      bothField,
    ),
    rollup: relations.length
      ? h(
          'div',
          { class: 'cv-dialog__group' },
          field('Relation', relation),
          field('Property to read', property),
          field('Show', aggregation),
        )
      : h('p', { class: 'muted' }, 'Add a relation property first. A rollup reads the rows it links to.'),
    formula: h(
      'div',
      { class: 'cv-dialog__group' },
      field('Formula', formula, 'Example: prop("Unit price") * Quantity'),
      outcome,
      h(
        'details',
        {},
        h('summary', {}, 'Functions'),
        h('p', { class: 'muted cv-functions' }, FORMULA_FUNCTIONS.join(', ')),
      ),
    ),
  };
  const syncDirection = () => {
    const other = others.find((c) => c.id === target.value);
    direction.replaceChildren(
      h('option', { value: '' }, 'On these rows'),
      ...(other?.schema ?? [])
        .filter((c) => c.type === 'relation' && !c.inverse)
        .map((c) => opt(c.name, 'On ' + other.title + ', in ' + c.name, column?.inverse ?? '')),
    );
    direction.parentElement.hidden = direction.options.length < 2;
    bothField.hidden = Boolean(column) || !other || Boolean(direction.value);
  };
  const syncProperty = () =>
    property.replaceChildren(
      ...options(
        [TITLE_COLUMN, ...(targetOf(relation.value)?.schema ?? []).map((c) => c.name)],
        column?.rollup?.property,
      ),
    );
  const known = new Set([TITLE_COLUMN, 'Name', ...collection.schema.map((c) => c.name)]);
  const checkFormula = () => {
    const tree = parseFormula(formula.value);
    for (const read of formulaProperties(tree))
      if (!known.has(read)) throw new Error('No property is called ' + read + '.');
    return tree;
  };
  const syncFormula = () => {
    if (!formula.value.trim()) {
      outcome.textContent = '';
      return;
    }
    try {
      const tree = checkFormula();
      outcome.textContent = sampleRow
        ? sampleRow.title +
          ': ' +
          (text(
            runFormula(tree, { prop: (n) => formulaValue(cellValue(sampleRow, n === 'Name' ? TITLE_COLUMN : n)) }),
          ) || 'blank')
        : 'This formula is valid.';
    } catch (error) {
      outcome.textContent = error.message;
    }
  };
  const sync = () => {
    const t = type.value;
    groups.options.hidden = !['select', 'status', 'multi-select'].includes(t);
    for (const key of ['relation', 'rollup', 'formula']) groups[key].hidden = t !== key;
  };
  type.addEventListener('change', sync);
  target.addEventListener('change', syncDirection);
  direction.addEventListener('change', () => (bothField.hidden = Boolean(column) || Boolean(direction.value)));
  relation.addEventListener('change', syncProperty);
  formula.addEventListener('input', syncFormula);

  const opened = formDialog({
    title: column ? 'Edit ' + column.name : 'New property',
    note: column ? 'Changing the type keeps every value as it is written in the notes.' : '',
    body: [field('Name', name), field('Type', type), Object.values(groups)],
    focus: name,
    extra: column && {
      label: 'Remove property',
      run: () => removeColumn(db, collection.id, column.name, { flushDrafts }),
    },
    save: async () => {
      const next = { ...(column ?? {}), name: name.value.trim(), type: type.value };
      for (const key of ['target', 'inverse', 'rollup', 'formula', 'read_only']) delete next[key];
      if (!groups.options.hidden)
        next.options = choices.value
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
      else delete next.options;
      if (next.type !== column?.type) delete next.notion_type;
      const other = others.find((c) => c.id === target.value);
      if (next.type === 'relation') {
        if (other) next.target = '[[' + other.title + ']]';
        if (direction.value) next.inverse = direction.value;
      }
      if (next.type === 'rollup') {
        if (!relation.value) throw new Error('A rollup needs a relation property.');
        next.rollup = { relation: relation.value, property: property.value, aggregation: aggregation.value };
      }
      if (next.type === 'formula') {
        checkFormula();
        next.formula = formula.value.trim();
      }
      if (column && next.name !== column.name) await renameColumn(db, collection.id, column.name, next.name);
      await saveColumn(db, collection.id, next, column ? next.name : null, { flushDrafts });
      if (!bothField.hidden && both.checked && next.type === 'relation' && other) {
        const taken = new Set((other.id === collection.id ? [...other.schema, next] : other.schema).map((c) => c.name));
        let mirror = collection.title;
        for (let n = 2; taken.has(mirror); n++) mirror = collection.title + ' ' + n;
        await saveColumn(
          db,
          other.id,
          { name: mirror, type: 'relation', target: '[[' + collection.title + ']]', inverse: next.name },
          null,
          { flushDrafts },
        );
      }
    },
  });
  syncDirection();
  syncProperty();
  syncFormula();
  sync();
  return opened;
}

const PICK_LIMIT = 100;

/** Choose the rows a relation cell links to. Resolves with `[[Title]]` links, or null. */
export async function pickRelated(db, row, column, value) {
  const now = (Array.isArray(value) ? value : value ? [value] : []).map(String);
  const chosen = new Map(now.map((link) => [linkLabel(link.replace(/\|[^\]]*(?=\]\])/, '')), link]));
  const home = column.target && db.resolveTitle(linkLabel(column.target));
  const pool = (home ? db.childrenOf(home.id) : db.getAllNotes())
    .filter((n) => n.id !== row.id && !/^noteforge_(view|template)\s*:/m.test(n.content.slice(0, 400)))
    .map((n) => n.title);
  // A linked title that is not in the list stays visible, so it can be kept or removed on purpose.
  const titles = [
    ...new Set([...chosen.keys(), ...pool.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))]),
  ];
  const search = h('input', { type: 'search', placeholder: 'Find a row', 'aria-label': 'Find a row' });
  const list = h('div', { class: 'cv-pick', role: 'group', 'aria-label': column.name });
  const more = h('p', { class: 'muted' });
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    const found = titles.filter((t) => t.toLowerCase().includes(q));
    list.replaceChildren(
      ...found.slice(0, PICK_LIMIT).map((title) =>
        h(
          'label',
          { class: 'cv-check' },
          h('input', {
            type: 'checkbox',
            checked: chosen.has(title),
            onchange: (e) => (e.target.checked ? chosen.set(title, '[[' + title + ']]') : chosen.delete(title)),
          }),
          ' ' + title,
          !pool.includes(title) &&
            h('span', { class: 'muted' }, home ? ' (not in ' + home.title + ')' : ' (no such note)'),
        ),
      ),
    );
    more.textContent =
      found.length > PICK_LIMIT
        ? found.length - PICK_LIMIT + ' more. Type to narrow the list.'
        : found.length
          ? ''
          : 'Nothing matches.';
  };
  search.addEventListener('input', paint);
  paint();
  return formDialog({
    title: column.name + ' of ' + row.title,
    note: home ? 'Rows from ' + home.title + '.' : 'Any note.',
    body: [search, list, more],
    focus: search,
    save: () => [...chosen.values()],
  });
}
