// Collections: database-style notes stored as ordinary Markdown.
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
// row keeps the targets' Notion ids under `notion_relations`. Rollup and formula columns
// declare their spec in the schema and show their last imported value read-only.
//
// Reached only through dynamic import(), so none of this joins the startup shell.

import { Note } from '../core/note.js';
import { isIsoDate, parseFrontmatter, removeFrontmatterProperty, setFrontmatterProperty } from './frontmatter.js';

export const COLLECTION_KEY = 'noteforge_collection';
export const VIEW_KEY = 'noteforge_view';
export const VIEW_TYPES = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline'];
export const RELATIONS_KEY = 'notion_relations';
export const TITLE_COLUMN = 'Title';
export const NO_VALUE = '__none__';
const TYPES = 'text select status multi-select date url number boolean relation rollup formula'.split(' ');
const OPS = ['equals', 'not_equals', 'contains', 'not_empty', 'empty'];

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

const cache = new WeakMap();
async function props(note) {
  const hit = note && cache.get(note);
  if (hit && hit.content === note.content) return hit.parsed;
  const parsed = note ? await parseFrontmatter(note.content || '') : { status: 'none', properties: new Map() };
  if (note) cache.set(note, { content: note.content, parsed });
  return parsed;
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
  const type = TYPES.includes(c.type) ? c.type : 'text';
  const out = { name, type, options: list(c.options) };
  if (Array.isArray(c.groups))
    out.groups = c.groups.map((g) => ({
      name: String(g?.name ?? ''),
      options: list(g?.options),
    }));
  if (c.notion_type) out.notion_type = String(c.notion_type);
  if (type === 'relation' && c.target) out.target = String(c.target);
  if (type === 'rollup') {
    const r = c.rollup || c;
    out.rollup = {
      relation: String(r.relation ?? ''),
      property: String(r.property ?? ''),
      aggregation: String(r.aggregation ?? ''),
    };
  }
  if (type === 'formula') out.formula = String(c.formula ?? c.expression ?? '');
  if (c.read_only === true || type === 'rollup' || type === 'formula') out.read_only = true;
  return out;
}

/** Collection definition for a note, or null when it is not a collection. */
export async function readCollection(note) {
  if (!note || note.isTrashed) return null;
  const p = await props(note);
  if (p.status !== 'valid' || !truthy(p.properties.get(COLLECTION_KEY))) return null;
  const defaults = plain(p.properties.get('collection_defaults'));
  return {
    id: note.id,
    title: note.title,
    schema: arr(p.properties.get('collection_schema')).map(normalizeColumn).filter(Boolean),
    defaults: defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? defaults : {},
  };
}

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
    filters: arr(p.properties.get('view_filters'))
      .map(plain)
      .filter((f) => f && typeof f === 'object' && String(f.property ?? '').trim())
      .map((f) => ({
        property: String(f.property).trim(),
        op: OPS.includes(f.op) ? f.op : 'equals',
        values: Array.isArray(f.values) ? f.values.map(String) : f.value == null ? [] : [String(f.value)],
      })),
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
  const p = await props(note);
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

/** Rows (child notes that are not saved views) and saved views of a collection. */
export async function collectionMembers(db, collectionId) {
  const rows = [];
  const views = [];
  for (const child of db.childrenOf(collectionId)) {
    if (child.isArchived) continue;
    const view = hasMarker(child.content, VIEW_KEY) ? await readView(child) : null;
    if (view) views.push(view);
    else rows.push(await readRow(child));
  }
  return { rows, views };
}

/** Where a note sits relative to collections: the collection, a view, a row, or nothing. */
export async function locateNote(db, id) {
  const note = db.getNote(id);
  if (!note) return null;
  if (await readCollection(note)) return { kind: 'collection', collectionId: id, viewId: null };
  if (!note.parentId || !(await readCollection(db.getNote(note.parentId)))) return null;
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

export const cellValue = (row, column) => (column === TITLE_COLUMN ? row.title : row.fields[column]);

export function isEmptyValue(v) {
  if (v == null) return true;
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
      : typeof v === 'object'
        ? JSON.stringify(v)
        : linkLabel(v);
const fold = (v) => String(v).normalize('NFKC').trim().toLowerCase();
const parts = (v) => (Array.isArray(v) ? v.map((e) => fold(linkLabel(e))) : [fold(text(v))]);

/** Does one row satisfy one filter? "equals" with several values means "is any of". */
export function matchesFilter(row, f) {
  const v = cellValue(row, f.property);
  const want = f.values.map(fold);
  if (f.op === 'empty') return isEmptyValue(v);
  if (f.op === 'not_empty') return !isEmptyValue(v);
  if (f.op === 'contains') return want.some((w) => w && fold(text(v)).includes(w));
  const hit = want.some((w) => parts(v).includes(w));
  if (f.op === 'not_equals') return !hit;
  return !want.length || hit;
}

/** Filter then sort rows for a view. Empty values always sort last. */
export function applyView(rows, view, collection) {
  const sorts = view?.sorts || [];
  return rows
    .filter((row) => (view?.filters || []).every((f) => matchesFilter(row, f)))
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
          type === 'number'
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

/** Columns a table shows: Title first, then the view's visible columns (or the whole schema). */
export function visibleColumns(collection, view) {
  const names = view?.columns?.length ? view.columns : collection.schema.map((c) => c.name);
  return [TITLE_COLUMN, ...names.filter((n) => n !== TITLE_COLUMN && n !== 'Name')];
}

/** Board columns: schema options (or status groups in order), unseen values, then "No value". */
export function groupRows(rows, property, collection) {
  const column = columnFor(collection, property);
  const order = column.options.length ? [...column.options] : (column.groups || []).flatMap((g) => g.options);
  const buckets = new Map(order.map((o) => [o, []]));
  const none = [];
  for (const row of rows) {
    const raw = cellValue(row, property);
    const values = (Array.isArray(raw) ? raw : [raw]).filter((v) => !isEmptyValue(v)).map(linkLabel);
    if (!values.length) none.push(row);
    for (const v of values) {
      if (!buckets.has(v)) {
        buckets.set(v, []);
        order.push(v);
      }
      buckets.get(v).push(row);
    }
  }
  const groups = order.map((v) => ({
    value: v,
    label: v,
    rows: buckets.get(v),
  }));
  if (none.length || !groups.length) groups.push({ value: NO_VALUE, label: 'No value', rows: none });
  return groups;
}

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
  if (type === 'multi-select') return list(Array.isArray(raw) ? raw : String(raw).split(','));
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
    await db.saveNoteWithReceipt(Note.fromJSON({ ...note.toJSON(), title: check.title ?? title })).completion;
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

/** Move a board card: write the grouping property (null clears it). */
export function moveRowToGroup(db, rowId, property, value, collection, options) {
  const column = columnFor(collection, property);
  const blank = value == null || value === NO_VALUE;
  if (column.type === 'multi-select') return setRowCell(db, rowId, column, blank ? [] : [value], options);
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
    for (const k of ['options', 'groups', 'notion_type', 'target', 'rollup', 'formula'])
      if (c[k] && !(Array.isArray(c[k]) && !c[k].length)) out[k] = c[k];
    if (c.read_only && c.type !== 'rollup' && c.type !== 'formula') out.read_only = true;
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

/** Add a row: a child note carrying the collection defaults in its frontmatter. */
export async function createRow(db, collectionId, { title = 'Untitled', fields = {}, body = '' } = {}) {
  const collection = await readCollection(db.getNote(collectionId));
  if (!collection) throw fail('That note is not a collection.');
  const entries = Object.entries({ ...collection.defaults, ...fields }).filter(
    ([k]) => k !== TITLE_COLUMN && k !== 'Name',
  );
  return db.createNote({
    title: db.availableTitle(title || 'Untitled'),
    content: await frontmatterFor(entries, body),
    parentId: collectionId,
  });
}

function viewEntries(view) {
  return [
    [VIEW_KEY, VIEW_TYPES.includes(view.type) ? view.type : 'table'],
    [
      'view_filters',
      (view.filters || []).map((f) => ({
        property: f.property,
        op: f.op || 'equals',
        ...(f.values?.length > 1 ? { values: [...f.values] } : f.values?.length === 1 ? { value: f.values[0] } : {}),
      })),
    ],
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
    ['view_column_widths', view.widths && Object.keys(readWidths(view.widths)).length ? readWidths(view.widths) : null],
  ];
}

async function viewContent(view, base = '') {
  let content = base;
  for (const [k, v] of viewEntries(view))
    content = empty(v)
      ? base
        ? await removeFrontmatterProperty(content, k)
        : content
      : await setFrontmatterProperty(content, k, v);
  return content;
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

/** Date-typed columns in schema order. */
export const dateColumns = (collection) => collection.schema.filter((c) => c.type === 'date').map((c) => c.name);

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
    const iso = property ? parseIsoDay(cellValue(row, property)) : null;
    if (!iso) unscheduled.push(row);
    else (byDay.get(iso) || byDay.set(iso, []).get(iso)).push(row);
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
    const start = startProp ? parseIsoDay(cellValue(row, startProp)) : null;
    if (!start) {
      unscheduled.push(row);
      continue;
    }
    const rawEnd = endProp ? parseIsoDay(cellValue(row, endProp)) : null;
    const end = rawEnd && rawEnd >= start ? rawEnd : start;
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
