// Collections: database-style notes stored as ordinary Markdown.
// Every key and value written here is specified in docs/spec/collections.md.
//
// A Collection is a parent note whose frontmatter declares `noteforge_collection: true`
// and a `collection_schema` list of columns. Its live child notes are the rows, and each
// row's fields live in that child's own YAML frontmatter, so property search (`prop:`),
// wikilinks, revision history, backups and Markdown export keep working. Saved views
// (Table or Board) are child notes carrying `noteforge_view: table|board` plus their
// filters, sorts, grouping and visible columns (`view_columns`).
//
// Column types cover Dave's widest Notion database, DB | Projects & Software:
// text, select, status, multi-select, date, url, number, boolean, relation, rollup,
// formula. Notion person/place map to text and created/last-edited time to date, with
// the original kept as `notion_type`. Relation cells hold `[[Target]]` wikilinks and the
// row keeps the targets' Notion ids under `notion_relations`. Rollup, formula and
// back-relation columns are computed by src/core/collection-engine.js when their spec is
// complete, and otherwise show their last imported value read-only.
//
// Reached only through dynamic import(), so none of this joins the startup shell.

import { LinkOperations } from '../core/link-operations.js';
import { Note } from '../core/note.js';
import { readDateRange } from '../core/property-types.js';
import { FormulaError, isTruthy, parseFormula, renameInFormula, runFormula } from './formula.js';
import {
  frontmatterReader,
  isIsoDate,
  removeFrontmatterProperty,
  renameFrontmatterProperty,
  setFrontmatterProperty,
} from './frontmatter.js';
import { addCalendarDays, addCalendarMonths, localDateKey, startOfWeek } from './local-date.js';

export const COLLECTION_KEY = 'noteforge_collection';
export const VIEW_KEY = 'noteforge_view';
export const TEMPLATE_KEY = 'noteforge_template';
export const VIEW_TYPES = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline'];
export const RELATIONS_KEY = 'notion_relations';
export const TITLE_COLUMN = 'Title';
export const NO_VALUE = '__none__';
export const COLUMN_TYPES =
  'text number select status multi-select date date-range boolean url email phone person files relation rollup formula created-time edited-time'.split(
    ' ',
  );
const COMPUTED_TYPES = ['rollup', 'formula', 'created-time', 'edited-time'];
const OPS = 'equals not_equals contains not_contains gt gte lt lte within not_empty empty'.split(' ');

const fail = (message) => Object.assign(new Error(message), { name: 'CollectionError' });
const plain = (v) =>
  v instanceof Map
    ? Object.fromEntries([...v].map(([k, e]) => [String(k), plain(e)]))
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : Array.isArray(v)
        ? v.map(plain)
        : v;
const list = (v) => (Array.isArray(v) ? [...new Set(v.map((e) => String(e).trim()).filter(Boolean))] : []);
const arr = (v) => (Array.isArray(v) ? v : []);
const truthy = (v) => v === true || v === 'true' || v === 'yes';

/** A value that could not be worked out. It reads as blank everywhere except on screen. */
export class CellError {
  constructor(message) {
    this.message = message;
  }
}

const cache = new WeakMap();
let read = null;
/** Load the YAML parser, after which readPropsSync() works. */
export const readyProps = async () => (read ||= await frontmatterReader());

/** A note's parsed frontmatter, cached until its Markdown changes. */
export function readPropsSync(note) {
  if (!note) return { status: 'none', properties: new Map() };
  const hit = cache.get(note);
  if (hit && hit.content === note.content) return hit.parsed;
  const parsed = read(note.content || '');
  cache.set(note, { content: note.content, parsed });
  return parsed;
}
async function props(note) {
  if (!read) await readyProps();
  return readPropsSync(note);
}

/** Synchronous marker check on the raw leading YAML (no YAML parser needed). */
export function hasMarker(content, key) {
  const source = String(content ?? '');
  if (!source.startsWith('---')) return false;
  const end = source.search(/\n(---|\.\.\.)\s*(\n|$)/);
  const head = end < 0 ? source : source.slice(0, end);
  return new RegExp('^' + key + '\\s*:\\s*(true|yes|' + VIEW_TYPES.join('|') + ')\\s*$', 'm').test(head);
}

/** Normalize one schema column, keeping relation/rollup/formula metadata slots. */
export function normalizeColumn(raw) {
  const c = plain(raw);
  const name = String(c?.name ?? '').trim();
  if (!name) return null;
  const type = COLUMN_TYPES.includes(c.type) ? c.type : 'text';
  const out = { name, type, options: list(c.options) };
  if (Array.isArray(c.groups))
    out.groups = c.groups.map((g) => ({
      name: String(g?.name ?? ''),
      options: list(g?.options),
    }));
  if (c.notion_type) out.notion_type = String(c.notion_type);
  if (type === 'relation' && c.target) out.target = String(c.target);
  if (type === 'relation' && c.inverse) out.inverse = String(c.inverse);
  if (type === 'rollup') {
    const r = c.rollup || c;
    out.rollup = {
      relation: String(r.relation ?? ''),
      property: String(r.property ?? ''),
      aggregation: String(r.aggregation ?? ''),
    };
  }
  if (type === 'formula') out.formula = String(c.formula ?? c.expression ?? '');
  if (c.read_only === true || out.inverse || COMPUTED_TYPES.includes(type)) out.read_only = true;
  return out;
}

/** Collection definition for a note, or null when it is not a collection. */
export async function readCollection(note) {
  if (!read) await readyProps();
  return readCollectionSync(note);
}

const definitions = new WeakMap();
export function readCollectionSync(note) {
  if (!note || note.isTrashed) return null;
  const p = readPropsSync(note);
  const hit = definitions.get(p);
  if (hit && hit.title === note.title) return hit;
  const collection = collectionFrom(note, p);
  if (collection) definitions.set(p, collection);
  return collection;
}

function collectionFrom(note, p) {
  if (p.status !== 'valid' || !truthy(p.properties.get(COLLECTION_KEY))) return null;
  const defaults = plain(p.properties.get('collection_defaults'));
  return {
    id: note.id,
    title: note.title,
    schema: arr(p.properties.get('collection_schema')).map(normalizeColumn).filter(Boolean),
    defaults: defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? defaults : {},
  };
}

/**
 * One stored filter: a condition, `{any: [...]}` / `{all: [...]}`, or `{formula: "..."}`.
 * An entry this version does not understand matches every row and is written back unchanged.
 */
export function readFilter(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry == null ? null : { raw: entry };
  for (const mode of ['any', 'all'])
    if (Array.isArray(entry[mode])) return { [mode]: entry[mode].map(readFilter).filter(Boolean) };
  if (typeof entry.formula === 'string') return { formula: entry.formula };
  const property = String(entry.property ?? '').trim();
  if (!property || (entry.op != null && !OPS.includes(entry.op))) return { raw: entry };
  return {
    property,
    op: entry.op ?? 'equals',
    values: Array.isArray(entry.values) ? entry.values.map(String) : entry.value == null ? [] : [String(entry.value)],
  };
}

const writeFilter = (f) => {
  if ('raw' in f) return f.raw;
  if (f.any) return { any: f.any.map(writeFilter) };
  if (f.all) return { all: f.all.map(writeFilter) };
  if (typeof f.formula === 'string') return { formula: f.formula };
  return {
    property: f.property,
    op: f.op || 'equals',
    ...(f.values?.length > 1 ? { values: [...f.values] } : f.values?.length === 1 ? { value: f.values[0] } : {}),
  };
};

/** Every condition in a filter list, including those inside groups. */
export const flatFilters = (filters) => filters.flatMap((f) => (f.any || f.all ? flatFilters(f.any || f.all) : [f]));

/** Saved view definition for a note, or null when it is not a view. */
export async function readView(note) {
  if (!note || note.isTrashed) return null;
  const p = await props(note);
  if (p.status !== 'valid') return null;
  const rawType = String(p.properties.get(VIEW_KEY) ?? '').toLowerCase();
  const altType = String(p.properties.get('view_type') ?? '').toLowerCase();
  const type = VIEW_TYPES.includes(rawType)
    ? rawType
    : truthy(rawType) && VIEW_TYPES.includes(altType)
      ? altType
      : null;
  if (!type) return null;
  const columns = p.properties.get('view_columns');
  const optStr = (k) => {
    const v = p.properties.get(k);
    return v == null ? null : String(v) || null;
  };
  return {
    id: note.id,
    title: note.title,
    collectionId: note.parentId,
    type,
    filters: arr(p.properties.get('view_filters')).map(plain).map(readFilter).filter(Boolean),
    sorts: arr(p.properties.get('view_sorts'))
      .map(plain)
      .filter((s) => s?.property)
      .map((s) => ({
        property: String(s.property),
        direction: String(s.direction).toLowerCase() === 'desc' ? 'desc' : 'asc',
      })),
    groupBy: optStr('view_group'),
    dateBy: optStr('view_date'),
    endDateBy: optStr('view_date_end'),
    columns: Array.isArray(columns) && columns.length ? columns.map(String) : null,
    hidden: Array.isArray(p.properties.get('view_hidden')) ? p.properties.get('view_hidden').map(String) : null,
    collapsed: arr(p.properties.get('view_collapsed')).map(String),
    template: linkLabel(p.properties.get('view_template')) || null,
    widths: readWidths(p.properties.get('view_column_widths')),
  };
}

export const MIN_COLUMN_WIDTH = 60;
export const MAX_COLUMN_WIDTH = 1200;

/** Column widths (px) saved in a view's view_column_widths map, clamped to sane bounds. */
export function readWidths(raw) {
  const map = plain(raw);
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const out = {};
  for (const [name, value] of Object.entries(map)) {
    const px = Math.round(Number(value));
    if (Number.isFinite(px) && px > 0) out[name] = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, px));
  }
  return out;
}

/** Move name within the shown columns so it lands before 'before' (or at the end when before is null). Title stays first. */
export function reorderColumns(shown, name, before) {
  if (name === TITLE_COLUMN || name === before || !shown.includes(name)) return [...shown];
  const rest = shown.filter((n) => n !== name);
  let at = before == null ? rest.length : rest.indexOf(before);
  if (at < 0) at = rest.length;
  if (rest[0] === TITLE_COLUMN && at === 0) at = 1;
  rest.splice(at, 0, name);
  return rest;
}

/** Move a shown column one step left (-1) or right (+1); used by the keyboard reorder. */
export function shiftColumn(shown, name, step) {
  const i = shown.indexOf(name);
  const j = i + step;
  if (i < 1 || j < 1 || j >= shown.length) return [...shown];
  const next = [...shown];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export const VIRTUAL_THRESHOLD = 200;

/** Rows to render for a scrolled table. At or below VIRTUAL_THRESHOLD rows every row renders; above it only the rows in (and just around) the viewport, with spacer heights standing in for the rest. */
export function virtualWindow(count, scrollTop, viewportHeight, rowHeight, overscan = 8) {
  if (count <= VIRTUAL_THRESHOLD || !(rowHeight > 0)) return { start: 0, end: count, top: 0, bottom: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);
  return {
    start,
    end,
    top: start * rowHeight,
    bottom: (count - end) * rowHeight,
  };
}

/** Live collections in title order. */
export async function listCollections(db) {
  const out = [];
  for (const note of db.getAllNotes())
    if (!note.isArchived && hasMarker(note.content, COLLECTION_KEY)) {
      const c = await readCollection(note);
      if (c) out.push(c);
    }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** One row: note identity plus its frontmatter fields as a plain object. */
export async function readRow(note) {
  if (!read) await readyProps();
  return readRowSync(note);
}

export function readRowSync(note) {
  const p = readPropsSync(note);
  const fields = {};
  if (p.status === 'valid') for (const [k, v] of p.properties) fields[String(k)] = plain(v);
  return {
    id: note.id,
    title: note.title || 'Untitled',
    fields,
    banner: note.banner || null,
    invalid: p.status === 'invalid',
  };
}

/** Rows, saved views and row templates among a collection's child notes. With an engine, computed columns are live. */
export async function collectionMembers(db, collectionId, engine = null) {
  if (!read) await readyProps();
  const rows = [];
  const views = [];
  const templates = [];
  const collection = engine && readCollectionSync(db.getNote(collectionId));
  for (const child of db.childrenOf(collectionId)) {
    if (child.isArchived) continue;
    const view = hasMarker(child.content, VIEW_KEY) ? await readView(child) : null;
    if (view) views.push(view);
    else if (hasMarker(child.content, TEMPLATE_KEY)) templates.push({ id: child.id, title: child.title });
    else rows.push(collection ? engine.row(child, collection) : readRowSync(child));
  }
  return { rows, views, templates: templates.sort((a, b) => a.title.localeCompare(b.title)) };
}

/** Where a note sits relative to collections: the collection, a view, a row, or nothing. */
export async function locateNote(db, id) {
  const note = db.getNote(id);
  if (!note) return null;
  if (await readCollection(note)) return { kind: 'collection', collectionId: id, viewId: null };
  if (!note.parentId || !(await readCollection(db.getNote(note.parentId)))) return null;
  if (hasMarker(note.content, TEMPLATE_KEY)) return { kind: 'template', collectionId: note.parentId, viewId: null };
  return (await readView(note))
    ? { kind: 'view', collectionId: note.parentId, viewId: id }
    : { kind: 'row', collectionId: note.parentId, viewId: null };
}

// --- values --------------------------------------------------------------

export function columnFor(collection, name) {
  if (name === TITLE_COLUMN) return { name, type: 'title', options: [] };
  return (
    collection.schema.find((c) => c.name === name) || {
      name,
      type: 'text',
      options: [],
    }
  );
}

export const isComputed = (column) => column?.read_only === true;

export const cellValue = (row, column) =>
  column === TITLE_COLUMN ? row.title : Object.hasOwn(row.fields, column) ? row.fields[column] : undefined;

export function isEmptyValue(v) {
  if (v == null || v instanceof CellError) return true;
  if (Array.isArray(v)) return !v.length;
  return typeof v === 'string' && !v.trim();
}

/** "[[Page|Alias]]" -> "Page"; plain text unchanged. */
export const linkLabel = (v) => {
  const m = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]\s*$/.exec(String(v ?? ''));
  return m ? (m[2] || m[1]).trim() : String(v ?? '');
};

export const text = (v) =>
  Array.isArray(v)
    ? v.map(linkLabel).join(', ')
    : v == null
      ? ''
      : v instanceof CellError
        ? 'Error: ' + v.message
        : typeof v === 'object'
          ? JSON.stringify(v)
          : linkLabel(v);
const fold = (v) => String(v).normalize('NFKC').trim().toLowerCase();
const parts = (v) => (Array.isArray(v) ? v.map((e) => fold(linkLabel(e))) : [fold(text(v))]);

const PLURAL = /^(past|next)\s+(\d+)\s+(day|week|month|year)s?$/i;
const SINGLE = /^(this|last|next)\s+(week|month|year)$/i;
const SHIFTED = /^today\s*([+-])\s*(\d+)\s*(d|w|m|y)?$/i;
const NEAR = { yesterday: -1, today: 0, tomorrow: 1 };

const step = (iso, n, unit) =>
  unit === 'm' || unit === 'y'
    ? addCalendarMonths(iso, unit === 'y' ? n * 12 : n)
    : addCalendarDays(iso, unit === 'w' ? n * 7 : n);

/** A date in a filter: `2026-12-25`, `today`, `tomorrow`, `yesterday`, `today+7` or `today-2w`. Null when it is none of these. */
export function resolveDay(value, today = localDateKey()) {
  const v = String(value ?? '')
    .trim()
    .toLowerCase();
  if (isIsoDate(v)) return v;
  if (Object.hasOwn(NEAR, v)) return addCalendarDays(today, NEAR[v]);
  const m = SHIFTED.exec(v);
  return m && Number(m[2]) < 100_000 ? step(today, Number(m[1] + m[2]), m[3] || 'd') : null;
}

/**
 * The first and last day of a period: `today`, `this week`, `last month`, `next year`,
 * `past 7 days` (ending today) or `next 30 days` (starting today). Weeks start on Sunday.
 */
export function resolvePeriod(value, today = localDateKey()) {
  const v = String(value ?? '')
    .trim()
    .toLowerCase();
  const day = resolveDay(v, today);
  if (day) return [day, day];
  let m = SINGLE.exec(v);
  if (m) {
    const unit = m[2][0];
    const start =
      unit === 'w' ? startOfWeek(today) : unit === 'm' ? today.slice(0, 8) + '01' : today.slice(0, 5) + '01-01';
    const from = step(start, { this: 0, last: -1, next: 1 }[m[1]], unit);
    return [from, addCalendarDays(step(from, 1, unit), -1)];
  }
  m = PLURAL.exec(v);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 10_000) return null;
  const [n, unit] = [Number(m[2]), m[3][0]];
  return m[1] === 'past'
    ? [addCalendarDays(step(today, -n, unit), 1), today]
    : [today, addCalendarDays(step(today, n, unit), -1)];
}

const asNumber = (v) => {
  const s = String(v).replace(/[$,%\s]/g, '');
  return s && Number.isFinite(Number(s)) ? Number(s) : null;
};

/** What a filter needs before it can do anything, or null when it is complete. */
export function filterProblem(f, today) {
  if ('raw' in f) return 'This filter was made by another version. It is kept but not applied.';
  if (f.any || f.all) return null;
  if (typeof f.formula === 'string') {
    try {
      parseFormula(f.formula);
      return null;
    } catch (error) {
      return error.message;
    }
  }
  if (f.op === 'empty' || f.op === 'not_empty') return null;
  if (!f.values.length) return 'Add a value.';
  if (f.op === 'within' && !resolvePeriod(f.values[0], today)) return 'Use a period such as this week or past 7 days.';
  if (/^[gl]te?$/.test(f.op) && asNumber(f.values[0]) === null && !resolveDay(f.values[0], today))
    return 'Use a number, a date like 2026-12-25, or today+7.';
  return null;
}

/** Turn one filter into a test over rows. A filter with a problem lets every row through. */
export function compileFilter(f, today = localDateKey()) {
  if (f.any || f.all) {
    const tests = (f.any || f.all).filter((c) => !filterProblem(c, today)).map((c) => compileFilter(c, today));
    if (!tests.length) return () => true;
    return f.any ? (row) => tests.some((test) => test(row)) : (row) => tests.every((test) => test(row));
  }
  if (filterProblem(f, today)) return () => true;
  if (typeof f.formula === 'string') {
    const tree = parseFormula(f.formula);
    return (row) => {
      try {
        return isTruthy(runFormula(tree, { prop: (name) => formulaValue(cellValue(row, name)), today: () => today }));
      } catch (error) {
        if (error instanceof FormulaError) return false;
        throw error;
      }
    };
  }
  const value = (row) => cellValue(row, f.property);
  const want = f.values.map(fold);
  if (f.op === 'empty') return (row) => isEmptyValue(value(row));
  if (f.op === 'not_empty') return (row) => !isEmptyValue(value(row));
  const contains = (row) => {
    const have = fold(text(value(row)));
    return want.some((w) => w && have.includes(w));
  };
  if (f.op === 'contains') return contains;
  if (f.op === 'not_contains') return (row) => !contains(row);
  if (f.op === 'within') {
    const [from, to] = resolvePeriod(f.values[0], today);
    return (row) => {
      const span = daySpan(value(row));
      return Boolean(span) && span.end >= from && span.start <= to;
    };
  }
  if (/^[gl]te?$/.test(f.op)) {
    const day = resolveDay(f.values[0], today);
    const limit = day || asNumber(f.values[0]);
    return (row) => {
      const v = value(row);
      const have = day ? daySpan(v)?.start : typeof v === 'number' ? v : null;
      if (have == null) return false;
      return f.op === 'gt'
        ? have > limit
        : f.op === 'gte'
          ? have >= limit
          : f.op === 'lt'
            ? have < limit
            : have <= limit;
    };
  }
  const hit = (row) => {
    const have = parts(value(row));
    return want.some((w) => have.includes(w));
  };
  return f.op === 'not_equals' ? (row) => !hit(row) : hit;
}

/** A cell as a formula sees it: relations read as titles. */
export const formulaValue = (v) =>
  v instanceof CellError
    ? null
    : Array.isArray(v)
      ? v.map((entry) => (typeof entry === 'string' ? linkLabel(entry) : entry))
      : typeof v === 'string'
        ? linkLabel(v)
        : v;

/** Filter then sort rows for a view. Empty values always sort last. */
export function applyView(rows, view, collection) {
  const sorts = view?.sorts || [];
  const today = localDateKey();
  const tests = (view?.filters || []).map((f) => compileFilter(f, today));
  return rows
    .filter((row) => tests.every((test) => test(row)))
    .sort((a, b) => {
      for (const s of sorts) {
        const l = cellValue(a, s.property);
        const r = cellValue(b, s.property);
        if (isEmptyValue(l) || isEmptyValue(r)) {
          if (isEmptyValue(l) !== isEmptyValue(r)) return isEmptyValue(l) ? 1 : -1;
          continue;
        }
        const type = columnFor(collection, s.property).type;
        const d =
          type === 'number' || (typeof l === 'number' && typeof r === 'number')
            ? Number(l) - Number(r)
            : type === 'boolean'
              ? Number(Boolean(l)) - Number(Boolean(r))
              : text(l).localeCompare(text(r), undefined, {
                  numeric: true,
                  sensitivity: 'base',
                });
        if (d) return s.direction === 'desc' ? -d : d;
      }
      return a.title.localeCompare(b.title, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
}

/**
 * Columns in a view's order, Title first. `view_columns` alone lists exactly what shows.
 * With `view_hidden`, everything shows except what it names, so a new column appears.
 */
export function visibleColumns(collection, view) {
  const schema = collection.schema.map((c) => c.name);
  let names = view?.columns?.length ? view.columns : schema;
  if (view?.hidden)
    names = [...names, ...schema.filter((n) => !names.includes(n))].filter((n) => !view.hidden.includes(n));
  return [TITLE_COLUMN, ...names.filter((n) => n !== TITLE_COLUMN && n !== 'Name')];
}

/** Properties shown on a card, list row, calendar entry or bar. Compact views stay short until someone chooses. */
export function cardColumns(collection, view, groupBy = null) {
  const names = visibleColumns(collection, view).filter((n) => n !== TITLE_COLUMN && n !== groupBy);
  if (view.columns?.length || view.hidden) return names;
  return names.slice(0, { board: 3, calendar: 0, timeline: 0 }[view.type]);
}

const monthLabel = (month) =>
  new Date(month + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

/** Rows by the value of one property: schema options (or status groups) in order, other values, then "No value". Dates group by month. */
export function groupRows(rows, property, collection) {
  const column = columnFor(collection, property);
  const byMonth = ['date', 'date-range', 'created-time', 'edited-time'].includes(column.type);
  const fixed = column.type === 'boolean' ? ['true', 'false'] : column.options;
  const order = fixed.length ? [...fixed] : (column.groups || []).flatMap((g) => g.options);
  const declared = order.length;
  const buckets = new Map(order.map((o) => [o, []]));
  const none = [];
  for (const row of rows) {
    const raw = cellValue(row, property);
    const values = (Array.isArray(raw) ? raw : [raw])
      .filter((v) => !isEmptyValue(v))
      .map((v) => (byMonth ? daySpan(v)?.start.slice(0, 7) : linkLabel(v)))
      .filter(Boolean);
    if (!values.length) none.push(row);
    for (const v of new Set(values)) {
      if (!buckets.has(v)) {
        buckets.set(v, []);
        order.push(v);
      }
      buckets.get(v).push(row);
    }
  }
  const extra = order.splice(declared);
  if (!declared) extra.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const label = (v) =>
    byMonth ? monthLabel(v) : column.type === 'boolean' ? (v === 'true' ? 'Checked' : 'Not checked') : v;
  const groups = [...order, ...extra].map((v) => ({ value: v, label: label(v), rows: buckets.get(v) }));
  if (none.length || !groups.length) groups.push({ value: NO_VALUE, label: 'No value', rows: none });
  return groups;
}

/** Can a row be moved to another group of this column by writing one value? */
export const canMoveGroup = (column) =>
  !isComputed(column) &&
  ['select', 'status', 'multi-select', 'boolean', 'relation', 'text', 'person'].includes(column.type);

// --- writing -------------------------------------------------------------

async function saveContent(db, note, content, flushDrafts) {
  if (content === note.content) return false;
  flushDrafts?.();
  await db.flush();
  const fresh = db.getNote(note.id);
  if (!fresh) throw fail('That note no longer exists.');
  if (fresh.content !== note.content) throw fail('The note changed while the collection was saving. Try again.');
  const result = await db.saveNoteWithReceipt(Note.fromJSON({ ...fresh.toJSON(), content })).completion;
  if (['conflict', 'failed', 'error', 'superseded'].includes(result?.status))
    throw fail('The change could not be saved.');
  return true;
}

const URL_OK = (v) => {
  try {
    return /^https?:$/.test(new URL(v).protocol);
  } catch {
    return false;
  }
};

/** Coerce user input for a column type; blank clears the property. */
function coerce(type, raw) {
  if (type === 'boolean') return raw === true || raw === 'true';
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return null;
  if (type === 'number') {
    const n = Number(String(raw).replace(/[$,%\s]/g, ''));
    if (!Number.isFinite(n)) throw fail('Enter a number.');
    return n;
  }
  if (type === 'date') {
    const d = String(raw).trim().slice(0, 10);
    if (!isIsoDate(d)) throw fail('Use a date like 2026-12-20.');
    return d;
  }
  if (type === 'url') {
    const u = String(raw).trim();
    if (!URL_OK(u)) throw fail('Only http:// and https:// links are allowed.');
    return u;
  }
  if (type === 'date-range') {
    const d = String(raw).trim();
    if (!daySpan(d)) throw fail('Use a date or a range like 2026-12-20/2026-12-24.');
    return d;
  }
  if (type === 'multi-select' || type === 'files') return list(Array.isArray(raw) ? raw : String(raw).split(','));
  if (type === 'relation')
    return list(Array.isArray(raw) ? raw : String(raw).split(/,(?![^[]*\]\])/)).map((e) =>
      /^\[\[.*\]\]$/.test(e) ? e : '[[' + e.replace(/^\[\[|\]\]$/g, '') + ']]',
    );
  return String(raw);
}

/** Set (or clear, with null) one cell of a row. Title renames the note; other columns edit frontmatter. */
export async function setRowCell(db, rowId, column, raw, { flushDrafts = null } = {}) {
  const note = db.getNote(rowId);
  if (!note) throw fail('That row no longer exists.');
  if (column.name === TITLE_COLUMN || column.type === 'title') {
    const title = String(raw ?? '').trim();
    if (!title) throw fail('A row needs a title.');
    if (title === note.title) return false;
    const check = db.validateLinkIdentity(note.id, title, note.aliases);
    if (!check.valid) throw fail(check.message || 'That title is taken.');
    flushDrafts?.();
    const links = new LinkOperations(db);
    const plan = links.planRename(note.id, title);
    // Links and relations to this row follow its new name, in the same transaction.
    if (plan.valid && plan.linkCount) await links.applyRenamePlan(plan);
    else await db.saveNoteWithReceipt(Note.fromJSON({ ...note.toJSON(), title: check.title ?? title })).completion;
    return true;
  }
  if (isComputed(column)) throw fail(column.name + ' is read-only.');
  const value = column.type === 'boolean' ? raw === true || raw === 'true' : coerce(column.type, raw);
  const clear = value === null || (Array.isArray(value) && !value.length);
  const content = clear
    ? await removeFrontmatterProperty(note.content, column.name)
    : await setFrontmatterProperty(note.content, column.name, value);
  return saveContent(db, note, content, flushDrafts);
}

/** Move a row to another group: write the grouping property (null clears it). With `from`, a list keeps its other values. */
export function moveRowToGroup(db, rowId, property, value, collection, { from = null, ...options } = {}) {
  const column = columnFor(collection, property);
  const blank = value == null || value === NO_VALUE;
  if (column.type === 'multi-select' || column.type === 'relation') {
    const now = from ? readRowSync(db.getNote(rowId)).fields[property] : [];
    const kept = (Array.isArray(now) ? now : now ? [now] : []).filter((v) => linkLabel(v) !== from);
    return setRowCell(db, rowId, column, blank ? kept : [...kept, value], options);
  }
  if (column.type === 'boolean') return setRowCell(db, rowId, column, !blank && String(value) === 'true', options);
  return setRowCell(
    db,
    rowId,
    { ...column, type: column.type === 'title' ? 'title' : 'text' },
    blank ? null : value,
    options,
  );
}

const empty = (v) => v === undefined || v === null || (Array.isArray(v) && !v.length);

export async function frontmatterFor(entries, body = '') {
  let content = '';
  for (const [k, v] of entries) if (!empty(v)) content = await setFrontmatterProperty(content, k, v);
  if (!body) return content;
  return content ? content.replace(/\n?$/, '\n') + body : body;
}

export const schemaToYaml = (schema) =>
  schema.map((c) => {
    const out = { name: c.name, type: c.type };
    for (const k of ['options', 'groups', 'notion_type', 'target', 'inverse', 'rollup', 'formula'])
      if (c[k] && !(Array.isArray(c[k]) && !c[k].length)) out[k] = c[k];
    if (c.read_only && !c.inverse && !COMPUTED_TYPES.includes(c.type)) out.read_only = true;
    return out;
  });

/** Create a collection parent note with its schema. */
export async function createCollection(db, { title, schema = [], defaults = {}, parentId = null, body = '' }) {
  const content = await frontmatterFor(
    [
      [COLLECTION_KEY, true],
      ['collection_schema', schemaToYaml(schema.map(normalizeColumn).filter(Boolean))],
      ['collection_defaults', Object.keys(defaults).length ? defaults : null],
    ],
    body,
  );
  return db.createNote({
    title: db.availableTitle(title || 'Untitled collection'),
    content,
    parentId,
  });
}

/** Values a new row needs to show up in a view: its simple "is" filters. */
export function rowDefaults(view, collection) {
  const out = {};
  for (const f of view?.filters || []) {
    if (f.op !== 'equals' || f.values?.length !== 1) continue;
    const column = columnFor(collection, f.property);
    if (column.type === 'title' || isComputed(column)) continue;
    try {
      const value = coerce(column.type, f.values[0]);
      if (value != null) out[f.property] = value;
    } catch {
      // A filter value the column cannot hold is no default.
    }
  }
  return out;
}

/**
 * Add a row: a child note with the collection's defaults, then `fields`. A template (a child note
 * marked `noteforge_template: true`) supplies its own properties and body instead.
 */
export async function createRow(
  db,
  collectionId,
  { title = 'Untitled', fields = {}, body = '', templateId = null } = {},
) {
  const collection = await readCollection(db.getNote(collectionId));
  if (!collection) throw fail('That note is not a collection.');
  const template = templateId && db.getNote(templateId);
  let content;
  if (template && template.parentId === collectionId) {
    content = await removeFrontmatterProperty(template.content, TEMPLATE_KEY);
    const own = readRowSync(template).fields;
    for (const [k, v] of Object.entries({ ...collection.defaults, ...fields }))
      if (!Object.hasOwn(own, k)) content = await setFrontmatterProperty(content, k, v);
  } else {
    const entries = Object.entries({ ...collection.defaults, ...fields }).filter(
      ([k]) => k !== TITLE_COLUMN && k !== 'Name',
    );
    content = await frontmatterFor(entries, body);
  }
  return db.createNote({ title: db.availableTitle(title || 'Untitled'), content, parentId: collectionId });
}

/** Add an empty row template: an ordinary child note, edited like any other. */
export async function createTemplate(db, collectionId, title = 'New template') {
  return db.createNote({
    title: db.availableTitle(title),
    content: await frontmatterFor([[TEMPLATE_KEY, true]]),
    parentId: collectionId,
  });
}

function viewEntries(view) {
  return [
    [VIEW_KEY, VIEW_TYPES.includes(view.type) ? view.type : 'table'],
    ['view_filters', (view.filters || []).map(writeFilter)],
    [
      'view_sorts',
      (view.sorts || []).map((s) => ({
        property: s.property,
        direction: s.direction || 'asc',
      })),
    ],
    ['view_group', view.groupBy || null],
    ['view_date', view.dateBy || null],
    ['view_date_end', view.endDateBy || null],
    ['view_columns', view.columns?.length ? [...view.columns] : null],
    ['view_collapsed', view.collapsed?.length ? [...view.collapsed] : null],
    ['view_template', view.template ? '[[' + view.template + ']]' : null],
    ['view_column_widths', view.widths && Object.keys(readWidths(view.widths)).length ? readWidths(view.widths) : null],
  ];
}

/** A view's settings as plain data, without its id or place. */
export const viewFields = ({
  type,
  filters,
  sorts,
  groupBy,
  dateBy,
  endDateBy,
  columns,
  hidden,
  collapsed,
  template,
  widths,
}) =>
  Object.fromEntries(
    Object.entries({
      type,
      filters: filters.map(writeFilter),
      sorts,
      groupBy,
      dateBy,
      endDateBy,
      columns,
      hidden,
      collapsed,
      template,
      widths,
    }).filter(([key, v]) => (key === 'hidden' ? v : !empty(v) && !(typeof v === 'object' && !Object.keys(v).length))),
  );

async function viewContent(view, base = '') {
  let content = base;
  for (const [k, v] of viewEntries(view))
    content = empty(v)
      ? base
        ? await removeFrontmatterProperty(content, k)
        : content
      : await setFrontmatterProperty(content, k, v);
  // An empty list still means something here: every column shows, and new ones will too.
  if (view.hidden) return setFrontmatterProperty(content, 'view_hidden', [...view.hidden]);
  return base ? removeFrontmatterProperty(content, 'view_hidden') : content;
}

/** Save a view as a child note of its collection. */
export async function createView(db, collectionId, view) {
  return db.createNote({
    title: db.availableTitle(view.title || 'View'),
    content: await viewContent(view),
    parentId: collectionId,
  });
}

/** Update a saved view note in place. */
export async function updateView(db, viewId, view, options = {}) {
  const note = db.getNote(viewId);
  if (!note) throw fail('That view no longer exists.');
  return saveContent(db, note, await viewContent(view, note.content), options.flushDrafts);
}

/** Starter views: All rows (table), a board per Lifecycle/Status, and a Profile Queue. */
export function starterViews(schema, title = '') {
  const views = [{ title: /grokbots/i.test(title) ? 'All Bots' : 'All rows', type: 'table' }];
  const board = schema.find((c) => /^lifecycle$/i.test(c.name)) || schema.find((c) => c.type === 'status');
  if (board)
    views.push({
      title: 'By ' + board.name,
      type: 'board',
      groupBy: board.name,
    });
  const profile = schema.find((c) => /^profile status$/i.test(c.name));
  if (profile) {
    const queue = profile.options.filter((o) => /needs review|update needed/i.test(o));
    views.push({
      title: 'Profile Queue',
      type: 'table',
      filters: [
        {
          property: profile.name,
          op: 'equals',
          values: queue.length ? queue : ['Needs review', 'Update needed'],
        },
      ],
    });
  }
  return views;
}

/** Columns that can place a row on a calendar, in schema order. */
export const dateColumns = (collection) =>
  collection.schema
    .filter((c) => ['date', 'date-range', 'created-time', 'edited-time'].includes(c.type))
    .map((c) => c.name);

/** The days a value covers: a date is one day, a range is several. */
export function daySpan(value) {
  const range = typeof value === 'string' ? readDateRange(value.trim()) : null;
  if (range) return range;
  const day = parseIsoDay(value);
  return day ? { start: day, end: day } : null;
}

const isoEpoch = (iso) => Date.parse(iso + 'T00:00:00Z') / 86400000;

/** Extract a valid YYYY-MM-DD day from a cell value, or null. */
export const parseIsoDay = (value) => {
  const s = text(value).trim().slice(0, 10);
  return isIsoDate(s) ? s : null;
};

/** Month grid (Sun..Sat) of rows bucketed by a date property, plus unscheduled rows. */
export function calendarMonth(rows, property, year, month) {
  const byDay = new Map();
  const unscheduled = [];
  for (const row of rows) {
    const span = property ? daySpan(cellValue(row, property)) : null;
    if (!span) unscheduled.push(row);
    // A range longer than a year fills only its first year of days.
    else
      for (let day = span.start, n = 0; day <= span.end && n < 366; day = addCalendarDays(day, 1), n++)
        (byDay.get(day) || byDay.set(day, []).get(day)).push(row);
  }
  const startDow = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const total = Math.ceil((startDow + daysInMonth) / 7) * 7;
  const cells = [];
  for (let i = 0; i < total; i++) {
    const dt = new Date(Date.UTC(year, month, 1 - startDow + i));
    const iso = dt.toISOString().slice(0, 10);
    cells.push({
      iso,
      day: dt.getUTCDate(),
      inMonth: dt.getUTCMonth() === month,
      rows: byDay.get(iso) || [],
    });
  }
  return { year, month, cells, unscheduled };
}

/** Chronological bar positions (leftPct / widthPct) across the scheduled span. */
export function timelineLayout(rows, startProp, endProp = null) {
  const raw = [];
  const unscheduled = [];
  for (const row of rows) {
    const span = startProp ? daySpan(cellValue(row, startProp)) : null;
    if (!span) {
      unscheduled.push(row);
      continue;
    }
    const { start } = span;
    const rawEnd = endProp ? daySpan(cellValue(row, endProp))?.end : null;
    const end = rawEnd && rawEnd >= start ? rawEnd : span.end;
    raw.push({ row, start, end, s: isoEpoch(start), e: isoEpoch(end) });
  }
  if (!raw.length) return { min: null, max: null, days: 0, items: [], unscheduled };
  raw.sort((a, b) => a.s - b.s || a.e - b.e || a.row.title.localeCompare(b.row.title));
  const minDay = raw[0].s;
  const maxItem = raw.reduce((a, b) => (b.e > a.e ? b : a), raw[0]);
  const days = Math.max(1, maxItem.e - minDay + 1);
  return {
    min: raw[0].start,
    max: maxItem.end,
    days,
    unscheduled,
    items: raw.map(({ row, start, end, s, e }) => ({
      row,
      start,
      end,
      leftPct: ((s - minDay) / days) * 100,
      widthPct: Math.max(100 / days, ((e - s + 1) / days) * 100),
    })),
  };
}

// --- changing several notes at once ------------------------------------------

/**
 * Write several notes in one transaction, each with a saved revision first.
 * `next` holds complete Note JSON; an id that does not exist yet is created.
 * @returns {Promise<() => Promise<void>>} undo, which refuses if one of the notes changed since.
 */
export async function commitTogether(db, next, reason = 'pre_property_edit') {
  db.onFlushDrafts?.();
  await db.flush();
  const before = next.map((n) => db.notes.get(n.id)?.toJSON() ?? null);
  await db.commitPlannedNotes(next, before.filter(Boolean), reason);
  return async () => {
    db.onFlushDrafts?.();
    await db.flush();
    const now = next.map((n) => db.notes.get(n.id)?.toJSON());
    if (
      now.some(
        (n, i) => !n || n.content !== next[i].content || n.parentId !== next[i].parentId || n.title !== next[i].title,
      )
    )
      throw fail(
        'One of these notes changed since, so this cannot be undone here. Revision history has the earlier version.',
      );
    // A note this step created goes to Trash; it is never destroyed.
    const back = before.map((n, i) => n ?? { ...now[i], deletedAt: new Date().toISOString() });
    await db.commitPlannedNotes(back, now, reason);
  };
}

/** The raw schema list, so keys this version does not know survive an edit. */
const rawSchema = (note) => arr(readPropsSync(note).properties.get('collection_schema')).map(plain);

/** Edit the stored schema. `change` gets the raw column list and returns the new one. */
export async function editSchema(db, collectionId, change, options = {}) {
  const note = db.getNote(collectionId);
  if (!(await readCollection(note))) throw fail('That note is not a collection.');
  const next = change(rawSchema(note));
  return saveContent(
    db,
    note,
    await setFrontmatterProperty(note.content, 'collection_schema', next),
    options.flushDrafts,
  );
}

/** Add a column, or replace the settings of the one called `name`. Unknown settings are kept. */
export function saveColumn(db, collectionId, column, name = null, options = {}) {
  const [clean] = schemaToYaml([normalizeColumn(column)]);
  return editSchema(
    db,
    collectionId,
    (columns) => {
      const at = columns.findIndex((c) => c?.name === name);
      if (columns.some((c, i) => i !== at && c?.name === clean.name) || clean.name === TITLE_COLUMN)
        throw fail('There is already a column called ' + clean.name + '.');
      if (at < 0) return [...columns, clean];
      const known = [
        'type',
        'options',
        'groups',
        'notion_type',
        'target',
        'inverse',
        'rollup',
        'formula',
        'read_only',
        'expression',
      ];
      const kept = Object.fromEntries(Object.entries(columns[at]).filter(([k]) => !known.includes(k)));
      return columns.with(at, { ...kept, ...clean });
    },
    options,
  );
}

/** Take a column out of the schema. The values stay in the notes. */
export const removeColumn = (db, collectionId, name, options) =>
  editSchema(db, collectionId, (columns) => columns.filter((c) => c?.name !== name), options);

const swap = (from, to) => (v) => (v === from ? to : v);

/** Rename a column everywhere at once: schema, rows, templates, saved views, formulas, and columns elsewhere that read it. */
export async function renameColumn(db, collectionId, from, to) {
  await readyProps();
  const name = String(to ?? '').trim();
  const collection = readCollectionSync(db.getNote(collectionId));
  if (!collection?.schema.some((c) => c.name === from)) throw fail('That column no longer exists.');
  if (!name || [TITLE_COLUMN, 'Name', ...collection.schema.map((c) => c.name)].includes(name))
    throw fail(name ? 'There is already a column called ' + name + '.' : 'A column needs a name.');
  const edits = new Map();
  const edit = async (note, fn) => {
    const content = await fn(note.content);
    if (content !== note.content) edits.set(note.id, { ...note.toJSON(), content });
  };
  const own = (c) => ({
    ...c,
    name: swap(from, name)(c.name),
    ...(c.formula ? { formula: renameInFormula(String(c.formula), from, name) } : {}),
    ...(c.rollup ? { rollup: { ...c.rollup, relation: swap(from, name)(c.rollup.relation) } } : {}),
  });
  const isHere = (target) => Boolean(target) && db.resolveTitle(linkLabel(target))?.id === collectionId;
  for (const other of await listCollections(db)) {
    const note = db.getNote(other.id);
    const before = rawSchema(note);
    const after = before.map((c) => {
      let next = c;
      if (c.rollup?.property === from && isHere(before.find((b) => b.name === c.rollup.relation)?.target))
        next = { ...next, rollup: { ...c.rollup, property: name } };
      if (c.inverse === from && isHere(c.target)) next = { ...next, inverse: name };
      return other.id === collectionId ? own(next) : next;
    });
    if (JSON.stringify(before) !== JSON.stringify(after))
      await edit(note, (content) => setFrontmatterProperty(content, 'collection_schema', after));
  }
  for (const child of db.childrenOf(collectionId)) {
    const view = hasMarker(child.content, VIEW_KEY) ? await readView(child) : null;
    if (!view) {
      const ids = readRowSync(child).fields[RELATIONS_KEY];
      await edit(child, async (content) => {
        const renamed = await renameFrontmatterProperty(content, from, name);
        if (!ids || !Object.hasOwn(ids, from)) return renamed;
        const { [from]: moved, ...rest } = ids;
        return setFrontmatterProperty(renamed, RELATIONS_KEY, { ...rest, [name]: moved });
      });
      continue;
    }
    const fix = swap(from, name);
    const filter = (f) =>
      f.any
        ? { any: f.any.map(filter) }
        : f.all
          ? { all: f.all.map(filter) }
          : f.formula
            ? { formula: renameInFormula(f.formula, from, name) }
            : f.property
              ? { ...f, property: fix(f.property) }
              : f;
    await edit(child, (content) =>
      viewContent(
        {
          ...view,
          filters: view.filters.map(filter),
          sorts: view.sorts.map((x) => ({ ...x, property: fix(x.property) })),
          groupBy: fix(view.groupBy),
          dateBy: fix(view.dateBy),
          endDateBy: fix(view.endDateBy),
          columns: view.columns?.map(fix) ?? null,
          hidden: view.hidden?.map(fix) ?? null,
          widths: Object.fromEntries(Object.entries(view.widths).map(([k, v]) => [fix(k), v])),
        },
        content,
      ),
    );
  }
  return commitTogether(db, [...edits.values()]);
}
