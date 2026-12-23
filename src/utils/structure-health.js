// Structure Health: finds what is wrong with typed notes and says how to put it right.
// Every fix is a plan of whole notes, written by commitTogether() in one transaction with a
// saved revision of each note first, so one step undoes it. Contract: docs/spec/collections.md.

import { Note } from '../core/note.js';
import { inspectBlockIds } from './block-links.js';
import { parse } from './blocks.js';
import {
  TEMPLATE_KEY,
  VIEW_KEY,
  daySpan,
  hasMarker,
  isComputed,
  isEmptyValue,
  linkLabel,
  readCollectionSync,
  readPropsSync,
  readRowSync,
  readyProps,
} from './collections.js';
import { isIsoDate, isSafeHttpUrl, removeFrontmatterProperty, setFrontmatterProperty } from './frontmatter.js';
import { splitFrontmatterSource } from './frontmatter-boundary.js';
import { normalizeTitle } from './helpers.js';
import { parseWikilinks, quotedWikilinks } from './wikilinks.js';

export const HEALTH_KINDS = {
  untyped: 'Rows without properties',
  mismatch: 'Values that do not fit their property',
  dangling: 'Links to notes that do not exist',
  duplicate: 'Repeated IDs',
  orphan: 'Notes whose parent is gone',
  unreadable: 'Properties that cannot be read',
};

const ID_COLUMN = /(^|[\s_-])id$/i;
const IDENTITIES = ['notion_id', 'noteforge_id'];

/** What `value` becomes in this column without losing anything, or undefined when it cannot. */
function convert(type, value) {
  const single = Array.isArray(value) && value.length === 1 ? value[0] : value;
  const s = typeof single === 'object' ? '' : String(single).trim();
  if (type === 'number') return /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : undefined;
  if (type === 'boolean') return /^(true|yes)$/i.test(s) ? true : /^(false|no)$/i.test(s) ? false : undefined;
  if (type === 'date') {
    const m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(s);
    const day = m && m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
    return day && isIsoDate(day) ? day : undefined;
  }
  if (type === 'url')
    return isSafeHttpUrl('https://' + s) && /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(s) ? 'https://' + s : undefined;
  if (type === 'multi-select' || type === 'files')
    return s
      ? s
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean)
      : undefined;
  if (type === 'relation') {
    const links = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'object' ? '' : String(v).trim()));
    return links.every((v) => v && !/[[\]|#^]/.test(linkLabel(v)))
      ? links.map((v) => (/^\[\[.*\]\]$/.test(v) ? v : '[[' + v + ']]'))
      : undefined;
  }
  return s || undefined;
}

function fits(column, value) {
  switch (column.type) {
    case 'number':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
    case 'date-range':
      // A date with a time still places the row on its day.
      return Boolean(daySpan(value));
    case 'url':
      return typeof value === 'string' && isSafeHttpUrl(value);
    case 'multi-select':
    case 'files':
      return Array.isArray(value);
    case 'relation':
      return (Array.isArray(value) ? value : [value]).every((v) => /^\s*\[\[[^\]]+\]\]\s*$/.test(String(v)));
    case 'select':
    case 'status':
      return typeof value !== 'object';
    default:
      return true;
  }
}

const optionsOf = (column) => [...column.options, ...(column.groups || []).flatMap((g) => g.options)];
const missingOptions = (column, value) => {
  const known = optionsOf(column);
  if (!known.length || !['select', 'status', 'multi-select'].includes(column.type)) return [];
  return (Array.isArray(value) ? value : [value]).map(String).filter((v) => !known.includes(v));
};

/** Edit one column of a stored schema inside a plan. */
async function planColumn(plan, collectionId, name, change) {
  const note = plan.get(collectionId);
  const schema = readCollectionSync(note)?.schema;
  if (!schema) return;
  const raw = (readPropsSync(note).properties.get('collection_schema') || []).map((c) =>
    c instanceof Map ? Object.fromEntries(c) : c,
  );
  const next = raw.map((c, i) =>
    c?.name === name
      ? {
          ...c,
          ...change(
            schema.find((x) => x.name === name),
            i,
          ),
        }
      : c,
  );
  plan.edit(collectionId, await setFrontmatterProperty(note.content, 'collection_schema', next));
}

/** Notes being changed by a fix. Later fixes in the same run see what earlier ones planned. */
class Plan {
  constructor(db) {
    this.db = db;
    this.next = new Map();
    this.titles = new Set();
  }
  get(id) {
    return this.next.get(id) ?? this.db.notes.get(id);
  }
  put(id, patch) {
    const now = this.get(id);
    if (now) this.next.set(id, Note.fromJSON({ ...now.toJSON(), ...patch }));
  }
  edit(id, content) {
    this.put(id, { content });
  }
  create(title) {
    const key = normalizeTitle(title);
    if (this.titles.has(key)) return;
    this.titles.add(key);
    const note = new Note({ title });
    this.next.set(note.id, note);
  }
}

const itemKey = (kind, noteId, detail) => kind + '\n' + noteId + '\n' + detail;

/**
 * Everything wrong in the vault, or in one collection when `collectionId` is given.
 * @returns {Promise<{key:string, kind:string, noteId:string, title:string, message:string, fixLabel:string|null, fix:((plan:Plan)=>Promise<void>)|null}[]>}
 */
export async function inspectStructure(db, collectionId = null) {
  await readyProps();
  const issues = [];
  const add = (kind, note, detail, message, fixLabel = null, fix = null) =>
    issues.push({
      key: itemKey(kind, note.id, detail),
      kind,
      noteId: note.id,
      title: note.title || 'Untitled',
      message,
      fixLabel,
      fix,
    });
  const live = db.getAllNotes();
  const notes = collectionId ? live.filter((n) => n.id === collectionId || n.parentId === collectionId) : live;
  const oldestFirst = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || (a.id < b.id ? -1 : 1);

  // IDs are compared across the whole vault, and reported only for the notes in view.
  const seen = new Map();
  const claim = (space, value, note) => {
    const key = space + '\n' + String(value).trim().toLowerCase();
    const first = seen.get(key);
    if (!first) seen.set(key, note);
    return first;
  };

  for (const note of [...live].sort(oldestFirst)) {
    const shown = !collectionId || note.id === collectionId || note.parentId === collectionId;
    const props = readPropsSync(note);
    if (props.status === 'invalid') {
      if (shown)
        add(
          'unreadable',
          note,
          'yaml',
          props.diagnostics?.[0]?.message || 'The properties at the top of this note are not valid YAML.',
        );
      continue;
    }
    const collection = note.parentId ? readCollectionSync(db.getNote(note.parentId)) : null;
    const isRow = collection && !hasMarker(note.content, VIEW_KEY) && !hasMarker(note.content, TEMPLATE_KEY);
    const { fields } = readRowSync(note);

    for (const name of IDENTITIES) {
      if (isEmptyValue(fields[name])) continue;
      const first = claim(name, fields[name], note);
      if (first && shown)
        add(
          'duplicate',
          note,
          name,
          name + ' is the same as in ' + first.title + '.',
          'Take it off this note',
          async (plan) =>
            plan.edit(note.id, await removeFrontmatterProperty(plan.get(note.id).content, name, { repair: true })),
        );
    }
    if (!isRow) continue;

    const columns = collection.schema.filter((c) => !isComputed(c));
    // An imported row whose cells were all blank is typed: its source is written on it.
    const typed = ['notion_id', 'notion_source', ...columns.map((c) => c.name)].some((name) =>
      Object.hasOwn(fields, name),
    );
    if (columns.length && !typed) {
      if (shown)
        add(
          'untyped',
          note,
          '',
          'Has none of the properties of ' + collection.title + '.',
          'Add the properties',
          async (plan) => {
            let { content } = plan.get(note.id);
            for (const c of columns)
              content = await setFrontmatterProperty(content, c.name, collection.defaults[c.name] ?? null);
            plan.edit(note.id, content);
          },
        );
      continue;
    }
    for (const column of columns) {
      const value = fields[column.name];
      if (isEmptyValue(value)) continue;
      if (['text', 'number'].includes(column.type) && ID_COLUMN.test(column.name)) {
        const first = claim('column\n' + collection.id + '\n' + column.name, value, note);
        if (first && shown)
          add(
            'duplicate',
            note,
            column.name,
            column.name + ' ' + value + ' is already used by ' + first.title + '.',
            'Give it a new ID',
            async (plan) => {
              const taken = new Set(
                db
                  .childrenOf(collection.id)
                  .map((n) => String(readRowSync(plan.get(n.id)).fields[column.name] ?? '').toLowerCase()),
              );
              let next = value;
              if (typeof value === 'number') next = Math.max(...[...taken].map(Number).filter(Number.isFinite)) + 1;
              else for (let n = 2; taken.has(String(next).toLowerCase()); n++) next = value + '-' + n;
              plan.edit(note.id, await setFrontmatterProperty(plan.get(note.id).content, column.name, next));
            },
          );
      }
      if (!shown) continue;
      const missing = missingOptions(column, value);
      if (fits(column, value)) {
        if (missing.length)
          add(
            'mismatch',
            note,
            column.name,
            column.name + ' has ' + missing.join(', ') + ', which is not one of its options.',
            'Add it to the options',
            (plan) =>
              planColumn(plan, collection.id, column.name, (c) => ({
                options: [...new Set([...c.options, ...missing])],
              })),
          );
        continue;
      }
      const shownValue =
        typeof value === 'object'
          ? JSON.stringify(value)
          : typeof value === 'string'
            ? 'the text “' + value + '”'
            : value;
      const message = column.name + ' is a ' + column.type.replace('-', ' ') + ', but holds ' + shownValue + '.';
      const converted = convert(column.type, value);
      if (converted !== undefined)
        add(
          'mismatch',
          note,
          column.name,
          message,
          'Change it to ' + (Array.isArray(converted) ? converted.map(linkLabel).join(', ') : converted),
          async (plan) =>
            plan.edit(note.id, await setFrontmatterProperty(plan.get(note.id).content, column.name, converted)),
        );
      else
        add('mismatch', note, column.name, message, 'Make ' + column.name + ' a text property', (plan) =>
          planColumn(plan, collection.id, column.name, () => ({ type: 'text' })),
        );
    }
  }

  const trash = new Map([...db.getTrash()].reverse().map((n) => [normalizeTitle(n.title), n]));
  const archived = new Map(db.getArchived().map((n) => [normalizeTitle(n.title), n]));
  for (const note of notes) {
    if (note.parentId && !db.getNote(note.parentId)) {
      const parent = db.notes.get(note.parentId);
      add(
        'orphan',
        note,
        'parent',
        parent
          ? 'Its parent, ' + parent.title + ', is in the ' + (parent.isTrashed ? 'Trash.' : 'Archive.')
          : 'Its parent no longer exists.',
        'Move it to the top level',
        async (plan) => plan.put(note.id, { parentId: null }),
      );
    }
    const split = splitFrontmatterSource(note.content);
    const body = split.hasFrontmatter ? note.content.slice(split.bodyStart) : note.content;
    const targets = new Map(parseWikilinks(body).map((t) => [normalizeTitle(t.target), t.target]));
    // Relations are quoted links in the frontmatter, which the body parser never sees.
    if (split.hasFrontmatter)
      for (const t of quotedWikilinks(note.content.slice(0, split.bodyStart)))
        targets.set(normalizeTitle(t.target), t.target);
    for (const [key, target] of targets) {
      if (!key || db.resolveTitleResult(target).status !== 'missing') continue;
      const old = trash.get(key) || archived.get(key);
      add(
        'dangling',
        note,
        key,
        'Links to ' +
          target +
          (trash.has(key)
            ? ', which is in the Trash.'
            : old
              ? ', which is in the Archive.'
              : ', which does not exist.'),
        old ? 'Bring ' + old.title + ' back' : 'Create ' + target,
        async (plan) =>
          old
            ? plan.put(old.id, {
                deletedAt: null,
                archivedAt: null,
                // Another note may have taken one of its other names meanwhile.
                aliases: old.aliases.filter((name) => db.resolveTitleResult(name).status === 'missing'),
              })
            : plan.create(target),
      );
    }
    for (const { id, entries } of body.includes('^') ? inspectBlockIds(body).duplicates : [])
      add(
        'duplicate',
        note,
        '^' + id,
        'The block ID ^' + id + ' is used ' + entries.length + ' times.',
        'Rename the later ones',
        async (plan) => {
          const now = plan.get(note.id).content;
          const start = splitFrontmatterSource(now).hasFrontmatter ? splitFrontmatterSource(now).bodyStart : 0;
          const used = new Set(
            parse(now.slice(start))
              .map((b) => b.meta?.blockId)
              .filter(Boolean),
          );
          let first = true;
          const marker = new RegExp('(\\s)\\^' + id.replace(/[-]/g, '\\$&') + '(?=[ \\t]*(?:\\r?\\n|$))', 'g');
          const renamed = now.slice(start).replace(marker, (all, space) => {
            if (first) {
              first = false;
              return all;
            }
            let next = id;
            for (let n = 2; used.has(next); n++) next = id.slice(0, 58) + '-' + n;
            used.add(next);
            return space + '^' + next;
          });
          plan.edit(note.id, now.slice(0, start) + renamed);
        },
      );
  }
  const order = Object.keys(HEALTH_KINDS);
  return issues.sort(
    (a, b) =>
      order.indexOf(a.kind) - order.indexOf(b.kind) || a.title.localeCompare(b.title, undefined, { numeric: true }),
  );
}

/** Plan several fixes as one change. Returns the Note JSON to write, for commitTogether(). */
export async function planFixes(db, issues) {
  const plan = new Plan(db);
  for (const issue of issues) if (issue.fix) await issue.fix(plan);
  return [...plan.next.values()]
    .map((note) => note.toJSON())
    .filter((next) => JSON.stringify(next) !== JSON.stringify(db.notes.get(next.id)?.toJSON()));
}
