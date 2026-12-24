// Obsidian Bases (.base) files: a collection's saved views and formulas as YAML, and back.
// A .base file holds no rows; Obsidian finds those by the folder in its filter.
// What Bases cannot say is kept under a `noteforge` key on each view, which is used on the
// way back only while the rest of that view still says the same. Contract: docs/spec/collections.md.

import {
  TITLE_COLUMN,
  collectionMembers,
  columnFor,
  createCollection,
  createView,
  readCollection,
  readFilter,
  resolveDay,
  resolvePeriod,
  saveColumn,
  schemaToYaml,
  viewFields,
} from './collections.js';
import { FormulaError, formulaProperties, parseFormula, toBasesFormula } from './formula.js';
import { loadYaml } from './frontmatter.js';

const TYPES = { table: 'table', list: 'list', gallery: 'cards' };
const FLIP = {
  equals: 'not_equals',
  not_equals: 'equals',
  contains: 'not_contains',
  not_contains: 'contains',
  empty: 'not_empty',
  not_empty: 'empty',
};
const COMPARE = { '==': 'equals', '!=': 'not_equals', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const compact = (o) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));

// --- writing -----------------------------------------------------------------

const refIn = (collection) => (name) => {
  if (name === TITLE_COLUMN || name === 'Name') return 'file.name';
  const scope = columnFor(collection, name).type === 'formula' ? 'formula' : 'note';
  return /^[A-Za-z_]\w*$/.test(name) ? scope + '.' + name : scope + '[' + JSON.stringify(name) + ']';
};
/** The property id used in `order` and `sort`. */
const idIn = (collection) => (name) =>
  name === TITLE_COLUMN ? 'file.name' : (columnFor(collection, name).type === 'formula' ? 'formula.' : 'note.') + name;

const dayExpression = (v) => {
  const m = /^today\s*(?:([+-])\s*(\d+)\s*([dwmy])?)?$/i.exec(v.trim());
  if (m)
    return (
      'today()' +
      (m[2] ? ' ' + m[1] + ' "' + m[2] + { d: 'd', w: 'w', m: 'M', y: 'y' }[(m[3] || 'd').toLowerCase()] + '"' : '')
    );
  if (/^yesterday$/i.test(v.trim())) return 'today() - "1d"';
  if (/^tomorrow$/i.test(v.trim())) return 'today() + "1d"';
  const day = resolveDay(v);
  return day && 'date(' + JSON.stringify(day) + ')';
};

/** One filter as a Bases filter: an expression, or an and/or object. Null when it has no value yet. */
function writeFilter(f, collection, warn) {
  if ('raw' in f) return null;
  if (f.any || f.all) {
    const parts = (f.any || f.all).map((c) => writeFilter(c, collection, warn)).filter(Boolean);
    return parts.length ? { [f.any ? 'or' : 'and']: parts } : null;
  }
  const ref = refIn(collection);
  if (typeof f.formula === 'string') {
    try {
      return toBasesFormula(parseFormula(f.formula), ref);
    } catch (error) {
      warn('A formula filter was left out: ' + error.message);
      return null;
    }
  }
  const x = ref(f.property);
  if (f.op === 'empty') return x + '.isEmpty()';
  if (f.op === 'not_empty') return '!' + x + '.isEmpty()';
  if (!f.values.length) return null;
  const { type } = columnFor(collection, f.property);
  const literal = (v) =>
    type === 'number' && Number.isFinite(Number(v)) ? v : type === 'boolean' ? String(v === 'true') : JSON.stringify(v);
  if (f.op === 'within') {
    const v = f.values[0].trim().toLowerCase();
    const day = dayExpression(v);
    if (day) return x + ' == ' + day;
    const span = /^(past|next)\s+(\d+)\s+(day|week|month|year)s?$/.exec(v);
    if (span) {
      const by = '"' + span[2] + { day: 'd', week: 'w', month: 'M', year: 'y' }[span[3]] + '"';
      return span[1] === 'past'
        ? { and: [x + ' > today() - ' + by, x + ' <= today()'] }
        : { and: [x + ' >= today()', x + ' < today() + ' + by] };
    }
    if (v === 'this month' || v === 'this year') {
      const form = v === 'this month' ? '"YYYY-MM"' : '"YYYY"';
      return x + '.format(' + form + ') == today().format(' + form + ')';
    }
    const range = resolvePeriod(v);
    if (!range) return null;
    warn('“' + f.property + ' is ' + v + '” was written with today’s dates, because Bases has no such period.');
    return { and: [x + ' >= date("' + range[0] + '")', x + ' <= date("' + range[1] + '")'] };
  }
  const sign = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[f.op];
  if (sign) return x + ' ' + sign + ' ' + (dayExpression(f.values[0]) || f.values[0]);
  const list = ['multi-select', 'relation', 'files'].includes(type);
  const not = f.op.startsWith('not_');
  const one = (v) => {
    if (f.op.endsWith('contains')) return (not ? '!' : '') + x + '.contains(' + JSON.stringify(v) + ')';
    if (list)
      return (
        (not ? '!' : '') +
        x +
        '.contains(' +
        (type === 'relation' ? 'link(' + JSON.stringify(v) + ')' : JSON.stringify(v)) +
        ')'
      );
    return x + (not ? ' != ' : ' == ') + literal(v);
  };
  const parts = f.values.map(one);
  return parts.length === 1 ? parts[0] : { [not ? 'and' : 'or']: parts };
}

function writeView(view, collection, warn) {
  const id = idIn(collection);
  const names = collection.schema.map((c) => c.name);
  const order = view.columns?.length ? view.columns.filter((n) => n !== TITLE_COLUMN) : names;
  const hidden = view.hidden || [];
  if (!TYPES[view.type]) warn('“' + view.title + '” is a ' + view.type + ', which Obsidian shows as a table.');
  const filters = view.filters.map((f) => writeFilter(f, collection, warn)).filter(Boolean);
  return compact({
    type: TYPES[view.type] || 'table',
    name: view.title,
    filters: filters.length ? { and: filters } : null,
    groupBy: view.groupBy ? { property: id(view.groupBy), direction: 'ASC' } : null,
    order: ['file.name', ...order.filter((n) => !hidden.includes(n)).map(id)],
    sort: view.sorts.map((s) => ({ property: id(s.property), direction: s.direction.toUpperCase() })),
  });
}

/** A collection's views as a .base file. */
export async function exportBase(db, collectionId) {
  const collection = await readCollection(db.getNote(collectionId));
  const { views } = await collectionMembers(db, collectionId);
  const warnings = new Set();
  const warn = (m) => warnings.add(m);
  const formulas = {};
  for (const c of collection.schema) {
    if (c.type === 'rollup' || c.inverse) warn(c.name + ' is worked out by NoteForge, so Obsidian shows it blank.');
    if (c.type !== 'formula' || !c.formula || c.formula.startsWith('notion:')) continue;
    try {
      formulas[c.name] = toBasesFormula(parseFormula(c.formula), refIn(collection));
    } catch (error) {
      warn('The formula ' + c.name + ' was left out: ' + error.message);
    }
  }
  const all = views.length
    ? views
    : [
        {
          title: 'All rows',
          type: 'table',
          filters: [],
          sorts: [],
          columns: null,
          hidden: null,
          groupBy: null,
          widths: {},
        },
      ];
  const { writeYaml } = await loadYaml();
  const doc = compact({
    filters: { and: ['file.inFolder(' + JSON.stringify(collection.title) + ')'] },
    formulas: Object.keys(formulas).length ? formulas : null,
    noteforge: { schema: schemaToYaml(collection.schema) },
    views: all.map((v) => ({ ...writeView(v, collection, warn), noteforge: viewFields(v) })),
  });
  return {
    text: writeYaml(doc),
    name: collection.title + '.base',
    warnings: [...warnings],
  };
}

// --- reading -----------------------------------------------------------------

const NAME = String.raw`(!?)\s*((?:note|formula)\.[\p{L}_][\p{L}\p{N}_]*|(?:note|formula)\["(?:[^"\\]|\\.)*"\]|file\.(?:base)?name|[\p{L}_][\p{L}\p{N}_]*)`;
const LITERAL = String.raw`("(?:[^"\\]|\\.)*"|'[^'\\]*'|-?\d+(?:\.\d+)?|true|false|date\("\d{4}-\d{2}-\d{2}"\)|today\(\)(?:\s*[+-]\s*"\d+\s*[dwMy]")?)`;
const SIMPLE = new RegExp('^' + NAME + String.raw`\s*(==|!=|>=|<=|>|<)\s*` + LITERAL + '$', 'u');
const METHOD = new RegExp('^' + NAME + String.raw`\.(isEmpty|contains)\((?:link\()?("(?:[^"\\]|\\.)*")?\)?\)$`, 'u');

const nameOf = (ref) => {
  if (/^file\.(base)?name$/.test(ref)) return TITLE_COLUMN;
  const bracket = /^(?:note|formula)\[(".*")\]$/.exec(ref);
  return bracket ? JSON.parse(bracket[1]) : ref.replace(/^(note|formula)\./, '');
};
const readLiteral = (literal) => {
  if (literal[0] === '"') return JSON.parse(literal);
  if (literal[0] === "'") return literal.slice(1, -1);
  const day = /^date\("(.*)"\)$/.exec(literal);
  if (day) return day[1];
  return literal
    .replace('today()', 'today')
    .replace(/\s+/g, '')
    .replace(/"(\d+)([dwMy])"/, (_, n, u) => n + u.toLowerCase());
};

function readExpression(source, warn) {
  const s = String(source).trim();
  if (/^!?file\.(inFolder|folder|ext|hasTag|hasLink|hasProperty|path|tags)\b/.test(s)) {
    if (!/^file\.(inFolder\(|folder\s*==|ext\s*==)/.test(s))
      warn('This filter was left out, because NoteForge has no match for it: ' + s);
    return null;
  }
  let m = SIMPLE.exec(s);
  if (m && !m[1] && !(m[3] === '!=' && /^(date|today)/.test(m[4]))) {
    const op = m[3] === '==' && /^(date|today)/.test(m[4]) ? 'within' : COMPARE[m[3]];
    return { property: nameOf(m[2]), op, values: [readLiteral(m[4])] };
  }
  m = METHOD.exec(s);
  if (m && (m[3] === 'isEmpty') === !m[4]) {
    const op = m[3] === 'isEmpty' ? 'empty' : 'contains';
    return { property: nameOf(m[2]), op: m[1] ? FLIP[op] : op, values: m[4] ? [JSON.parse(m[4])] : [] };
  }
  try {
    parseFormula(s);
    return { formula: s };
  } catch (error) {
    if (!(error instanceof FormulaError)) throw error;
    warn('This filter was left out: ' + s);
    return null;
  }
}

function readFilters(raw, warn) {
  if (raw == null) return null;
  if (typeof raw === 'string') return readExpression(raw, warn);
  const group = (key) =>
    (Array.isArray(raw[key]) ? raw[key] : raw[key] == null ? [] : [raw[key]])
      .map((f) => readFilters(f, warn))
      .filter(Boolean);
  const all = group('and').flatMap((f) => f.all ?? [f]);
  const any = group('or');
  if (any.length) all.push(any.length === 1 ? any[0] : { any });
  for (const f of group('not')) {
    if (f.op && FLIP[f.op]) all.push({ ...f, op: FLIP[f.op] });
    else if (f.formula) all.push({ formula: 'not (' + f.formula + ')' });
    else warn('A “not” group was left out, because NoteForge cannot turn it round.');
  }
  return all.length > 1 ? { all } : (all[0] ?? null);
}

/** Read .base text. Returns formulas and views, and says what could not be read. */
export async function readBase(source) {
  const { readYaml, plainObject } = await loadYaml();
  let base = null;
  try {
    base = plainObject(readYaml(String(source).replace(/\r\n?/g, '\n'), { maxAliasCount: 0 }).value);
  } catch {
    // Said below.
  }
  if (!base || typeof base !== 'object' || Array.isArray(base)) throw new Error('This is not a readable .base file.');
  const warnings = new Set();
  const warn = (m) => warnings.add(m);
  const formulas = [];
  for (const [name, formula] of Object.entries(base.formulas || {})) {
    try {
      parseFormula(formula);
      formulas.push({ name, type: 'formula', formula: String(formula) });
    } catch (error) {
      warn('The formula ' + name + ' was left out: ' + error.message);
    }
  }
  const shared = readFilters(base.filters, warn);
  const views = (Array.isArray(base.views) ? base.views : []).map((v, i) => {
    const own = readFilters(v.filters, warn);
    if (v.limit != null) warn('The row limit of ' + (v.name || 'a view') + ' is not used.');
    if (v.summaries)
      warn('The summaries of ' + (v.name || 'a view') + ' are not used. A chart or a rollup can show them.');
    if (v.type && !Object.values(TYPES).includes(v.type)) warn(v.type + ' views open as a table.');
    const order = (Array.isArray(v.order) ? v.order : [])
      .map((n) => nameOf(String(n)))
      .filter((n) => !/^file\./.test(n));
    const flat = (f) => (!f ? [] : f.all ? f.all : [f]);
    return {
      title: String(v.name || 'View ' + (i + 1)),
      type: Object.keys(TYPES).find((t) => TYPES[t] === v.type) || 'table',
      filters: [...flat(shared), ...flat(own)],
      sorts: (Array.isArray(v.sort) ? v.sort : [])
        .filter((s) => s?.property)
        .map((s) => ({
          property: nameOf(String(s.property)),
          direction: /^desc$/i.test(s.direction) ? 'desc' : 'asc',
        })),
      groupBy: v.groupBy ? nameOf(String(v.groupBy.property ?? v.groupBy)) : null,
      columns: order.length ? order : null,
      shared: flat(shared),
      source: v,
    };
  });
  const schema = Array.isArray(base.noteforge?.schema) ? base.noteforge.schema.filter((c) => c?.name) : [];
  return { formulas, views, schema, warnings: [...warnings] };
}

const propertiesOf = (view) => {
  const names = new Set([...(view.columns || []), ...view.sorts.map((s) => s.property), view.groupBy]);
  const walk = (f) => {
    if (f.property) names.add(f.property);
    if (f.formula) for (const n of formulaProperties(parseFormula(f.formula))) names.add(n);
    for (const c of f.any || f.all || []) walk(c);
  };
  view.filters.forEach(walk);
  return [...names].filter((n) => n && n !== TITLE_COLUMN && n !== 'Name');
};

/**
 * Add the views and formulas of a .base file to a collection, or to a new one called `title`.
 * Nothing already in the collection is replaced.
 */
export async function importBase(db, source, { collectionId = null, title = 'Imported base' } = {}) {
  const { formulas, views, schema, warnings } = await readBase(source);
  if (!formulas.length && !views.length) throw new Error('This .base file has no views or formulas.');
  let id = collectionId;
  if (!id) id = (await createCollection(db, { title })).id;
  const names = () => readCollection(db.getNote(id)).then((c) => c.schema.map((x) => x.name));
  // A file NoteForge wrote also says what type each property is.
  for (const column of schema) if (!(await names()).includes(String(column.name))) await saveColumn(db, id, column);
  for (const column of formulas) {
    if (schema.some((c) => c.name === column.name)) continue;
    if ((await names()).includes(column.name))
      warnings.push(column.name + ' already exists here, so its formula was not changed.');
    else await saveColumn(db, id, column);
  }
  for (const view of views)
    for (const name of propertiesOf(view))
      if (!(await names()).includes(name)) await saveColumn(db, id, { name, type: 'text' });
  const collection = await readCollection(db.getNote(id));
  const all = collection.schema.map((c) => c.name);
  const created = [];
  for (const { source: raw, shared, ...view } of views) {
    let next = { ...view, hidden: view.columns ? all.filter((n) => !view.columns.includes(n)) : null };
    const kept = raw.noteforge && viewFrom(raw.noteforge, view.title);
    if (kept) {
      const { noteforge, ...rest } = raw;
      // Untouched since NoteForge wrote it: take the original, which says more.
      if (
        !shared.length &&
        same(
          writeView(kept, collection, () => {}),
          rest,
        )
      )
        next = kept;
      else
        next = {
          ...next,
          type: kept.type,
          dateBy: kept.dateBy,
          endDateBy: kept.endDateBy,
          template: kept.template,
          widths: kept.widths,
        };
    }
    created.push((await createView(db, id, next)).id);
  }
  return {
    collectionId: id,
    title: collection.title,
    views: created.length,
    formulas: formulas.length,
    viewId: created[0] ?? null,
    warnings,
  };
}

function viewFrom(raw, title) {
  if (!raw || typeof raw !== 'object') return null;
  const list = (v) => (Array.isArray(v) ? v.map(String) : null);
  const word = (v) => (v == null ? null : String(v));
  return {
    title,
    type: String(raw.type || 'table'),
    filters: (Array.isArray(raw.filters) ? raw.filters : []).map(readFilter).filter(Boolean),
    sorts: (Array.isArray(raw.sorts) ? raw.sorts : []).filter((s) => s?.property),
    groupBy: word(raw.groupBy),
    dateBy: word(raw.dateBy),
    endDateBy: word(raw.endDateBy),
    columns: list(raw.columns),
    hidden: list(raw.hidden),
    collapsed: list(raw.collapsed) || [],
    template: word(raw.template),
    widths: raw.widths && typeof raw.widths === 'object' ? raw.widths : {},
  };
}
