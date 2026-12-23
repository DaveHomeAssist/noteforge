// Live values for computed Collection columns: relations that point back, rollups,
// formulas and created/edited dates. Nothing here is stored. A value is worked out
// when something asks for it, kept with the list of notes it was read from, and
// thrown away when one of those notes changes. Nobody presses a refresh button and
// no change rebuilds a whole collection. Contract: docs/spec/collections.md.

import {
  CellError,
  TITLE_COLUMN,
  cellValue,
  formulaValue,
  isEmptyValue,
  linkLabel,
  readCollectionSync,
  readRowSync,
  readyProps,
  daySpan,
} from '../utils/collections.js';
import { FormulaError, meanOf, median, parseFormula, runFormula, sumOf } from '../utils/formula.js';
import { normalizeTitle } from '../utils/helpers.js';
import { localDateKey } from '../utils/local-date.js';

const share = (n, all) => (all ? Math.round((n / all) * 1000) / 10 : null);
const days = (values) => values.map(daySpan).filter(Boolean);
const nums = (values) => values.filter((v) => typeof v === 'number');
const uniq = (values) => [...new Map(values.map((v) => [JSON.stringify(v), v])).values()];
const pickDay = (values, end, last) => {
  const list = days(values)
    .map((s) => s[end])
    .sort();
  return list.at(last ? -1 : 0) ?? null;
};

// `per` is one entry per related row; `flat` is every single value, blanks removed.
const AGGREGATIONS = {
  show_original: (per, flat) => flat,
  show_unique: (per, flat) => uniq(flat),
  count: (per) => per.length,
  count_values: (per, flat) => flat.length,
  unique: (per, flat) => uniq(flat).length,
  empty: (per) => per.filter(isEmptyValue).length,
  not_empty: (per) => per.filter((v) => !isEmptyValue(v)).length,
  percent_empty: (per) => share(per.filter(isEmptyValue).length, per.length),
  percent_not_empty: (per) => share(per.filter((v) => !isEmptyValue(v)).length, per.length),
  checked: (per) => per.filter((v) => v === true).length,
  unchecked: (per) => per.filter((v) => v !== true).length,
  percent_checked: (per) => share(per.filter((v) => v === true).length, per.length),
  percent_unchecked: (per) => share(per.filter((v) => v !== true).length, per.length),
  sum: (per, flat) => (nums(flat).length ? sumOf(nums(flat)) : null),
  average: (per, flat) => meanOf(nums(flat)),
  median: (per, flat) => median(nums(flat)),
  min: (per, flat) => (nums(flat).length ? Math.min(...nums(flat)) : null),
  max: (per, flat) => (nums(flat).length ? Math.max(...nums(flat)) : null),
  range: (per, flat) => (nums(flat).length ? sumOf([Math.max(...nums(flat)), -Math.min(...nums(flat))]) : null),
  earliest_date: (per, flat) => pickDay(flat, 'start', false),
  latest_date: (per, flat) => pickDay(flat, 'end', true),
  date_range: (per, flat) => {
    const start = pickDay(flat, 'start', false);
    const end = pickDay(flat, 'end', true);
    return start && (start === end ? start : start + '/' + end);
  },
};
// Names Notion and people use for the same thing.
const SAME = {
  count_all: 'count',
  count_unique_values: 'unique',
  count_unique: 'unique',
  count_empty: 'empty',
  count_not_empty: 'not_empty',
  show: 'show_original',
  mean: 'average',
};
export const AGGREGATION_NAMES = Object.keys(AGGREGATIONS);

/** The aggregation a rollup asks for, or null when NoteForge does not have it. */
export function aggregationName(name) {
  const key = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const found = SAME[key] ?? key;
  return Object.hasOwn(AGGREGATIONS, found) ? found : null;
}

const keyOf = (id, column) => id + '\n' + column;

export class CollectionEngine {
  /** @param {any} db @param {import('./edge-index.js').EdgeIndex} edges */
  constructor(db, edges) {
    this.db = db;
    this.edges = edges;
    this.memo = new Map(); // key -> { value, reads: Set<source> }
    this.readers = new Map(); // source -> Set<key>
    this.trees = new Map(); // formula source -> parsed tree or Error
    this.active = new Set();
    this.frames = [];
    this.day = localDateKey();
    this.computed = 0; // how many values were worked out, for tests and budgets
    this.names = new Map(db.getAllNotes().map((note) => [note.id, this.#namesOf(note)]));
    this.unsubscribe = db.subscribe((_, ids) => this.#changed(ids));
  }

  /** The engine for a database: one per vault, on the shared link index. */
  static async for(db) {
    const [index] = await Promise.all([db.initializeKnowledgeIndex(), readyProps()]);
    return new CollectionEngine(db, index.edges);
  }

  destroy() {
    this.unsubscribe();
  }

  #namesOf(note) {
    return note && !note.isTrashed && !note.isArchived
      ? [note.title, ...(note.aliases || [])].map(normalizeTitle).filter(Boolean)
      : [];
  }

  // --- what depends on what ------------------------------------------------
  // Sources: `note:<id>`, `name:<title>` (which note a link resolves to),
  // `into:<id>` (relations that point at a note) and `today`.

  #reads(source) {
    this.frames.at(-1)?.add(source);
  }

  #drop(source) {
    const keys = this.readers.get(source);
    if (!keys) return;
    for (const key of [...keys]) {
      for (const other of this.memo.get(key)?.reads ?? []) this.readers.get(other)?.delete(key);
      this.memo.delete(key);
    }
    this.readers.delete(source);
  }

  #changed(ids) {
    // A restore, an import or another window replaced notes wholesale.
    if (!Array.isArray(ids)) {
      this.memo.clear();
      this.readers.clear();
      this.names = new Map(this.db.getAllNotes().map((note) => [note.id, this.#namesOf(note)]));
      return;
    }
    for (const id of ids) {
      this.#drop('note:' + id);
      const before = this.names.get(id) ?? [];
      const after = this.#namesOf(this.db.notes.get(id));
      if (before.join('\n') !== after.join('\n')) {
        for (const name of [...before, ...after]) this.#drop('name:' + name);
        // A name now resolves elsewhere, so any note may have gained or lost a relation.
        for (const source of [...this.readers.keys()]) if (source.startsWith('into:')) this.#drop(source);
        this.names.set(id, after);
      }
      for (const edge of this.edges.from(id, 'relation')) this.#drop('into:' + edge.target);
    }
  }

  // --- values --------------------------------------------------------------

  /** One cell of one note, live. */
  value(id, name) {
    this.#reads('note:' + id);
    const note = this.db.getNote(id);
    if (!note) return null;
    if (name === TITLE_COLUMN) return note.title;
    const collection = this.#collectionOf(note);
    const column = collection?.schema.find((c) => c.name === name);
    if (!column || !this.isLive(column, collection)) return cellValue(readRowSync(note), name);
    return this.#compute(note, column, collection);
  }

  #collectionOf(note) {
    if (!note.parentId) return null;
    this.#reads('note:' + note.parentId);
    return readCollectionSync(this.db.getNote(note.parentId));
  }

  /** Is this column worked out here, or does it only show what an import left behind? */
  isLive(column, collection) {
    if (column.type === 'created-time' || column.type === 'edited-time' || column.inverse) return true;
    if (column.type === 'rollup')
      return Boolean(
        aggregationName(column.rollup.aggregation) &&
          collection.schema.some((c) => c.name === column.rollup.relation && c.type === 'relation'),
      );
    return column.type === 'formula' && Boolean(column.formula) && !column.formula.startsWith('notion:');
  }

  #compute(note, column, collection) {
    const key = keyOf(note.id, column.name);
    if (this.day !== localDateKey()) {
      this.day = localDateKey();
      this.#drop('today');
    }
    let entry = this.memo.get(key);
    if (!entry) {
      if (this.active.has(key)) throw new FormulaError(column.name + ' depends on itself.');
      const reads = new Set(['note:' + note.id, 'note:' + collection.id]);
      this.active.add(key);
      this.frames.push(reads);
      let value;
      try {
        this.computed++;
        value = this.#work(note, column);
      } catch (error) {
        if (!(error instanceof FormulaError)) throw error;
        value = new CellError(error.message);
      } finally {
        this.frames.pop();
        this.active.delete(key);
      }
      entry = { value, reads };
      this.memo.set(key, entry);
      for (const source of reads) {
        const keys = this.readers.get(source);
        if (keys) keys.add(key);
        else this.readers.set(source, new Set([key]));
      }
    }
    // Whatever asked for this value depends on everything it was read from.
    for (const source of entry.reads) this.#reads(source);
    return entry.value;
  }

  #work(note, column) {
    if (column.type === 'created-time') return localDateKey(new Date(note.createdAt));
    if (column.type === 'edited-time') return localDateKey(new Date(note.updatedAt));
    if (column.inverse) return this.#pointingAt(note, column).map((other) => '[[' + other.title + ']]');
    if (column.type === 'rollup') return this.#rollup(note, column.rollup);
    let tree = this.trees.get(column.formula);
    if (!tree) {
      try {
        tree = parseFormula(column.formula);
      } catch (error) {
        tree = error;
      }
      this.trees.set(column.formula, tree);
    }
    if (tree instanceof Error) throw tree;
    return runFormula(tree, {
      prop: (name) => {
        const value = this.value(note.id, name);
        // An error travels: a total over a broken column is not a smaller total.
        if (value instanceof CellError) throw new FormulaError(value.message);
        return formulaValue(value);
      },
      today: () => {
        this.#reads('today');
        return this.day;
      },
    });
  }

  /** Rows whose `column.inverse` relation points at this note. */
  #pointingAt(note, column) {
    this.#reads('into:' + note.id);
    const target = column.target ? this.#resolve(column.target) : null;
    const found = new Map();
    for (const edge of this.edges.to(note.id, 'relation')) {
      if (edge.property !== column.inverse) continue;
      this.#reads('note:' + edge.source);
      const other = this.db.getNote(edge.source);
      if (other && (!target || other.parentId === target.id)) found.set(other.id, other);
    }
    return [...found.values()].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  }

  #resolve(link) {
    const title = linkLabel(String(link).replace(/\|[^\]]*(?=\]\])/, ''));
    this.#reads('name:' + normalizeTitle(title));
    return this.db.resolveTitle(title);
  }

  /** The notes a relation cell points at. A link to no note is skipped, and Structure Health lists it. */
  related(id, relation) {
    const value = this.value(id, relation);
    const links = Array.isArray(value) ? value : isEmptyValue(value) ? [] : [value];
    return links.map((link) => this.#resolve(link)).filter(Boolean);
  }

  #rollup(note, { relation, property, aggregation }) {
    const per = this.related(note.id, relation).map((other) => {
      const value = this.value(other.id, !property || property === 'Name' ? TITLE_COLUMN : property);
      if (value instanceof CellError) throw new FormulaError(value.message);
      return value;
    });
    const flat = per.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => !isEmptyValue(v));
    return AGGREGATIONS[aggregationName(aggregation)](per, flat);
  }

  // --- rows ----------------------------------------------------------------

  /** A row whose computed columns are worked out when they are first read. */
  row(note, collection) {
    const row = readRowSync(note);
    for (const column of collection.schema) {
      if (!column.read_only || !this.isLive(column, collection)) continue;
      const get = () => this.value(note.id, column.name);
      Object.defineProperty(row.fields, column.name, { get, enumerable: true, configurable: true });
    }
    return row;
  }
}
