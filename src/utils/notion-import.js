import { Note } from '../core/note.js';
// Notion CSV / Markdown importer for Collections.
//
// Accepts a Notion database CSV export and, optionally, exported Markdown page
// files (matched by the 32-hex Notion id suffix in the filename, else by title).
// Creates a Collection parent note plus one child note per row, with the row's
// properties in YAML frontmatter and `notion_id` / `notion_source` kept so relations
// can be rebuilt later. Page bodies get Notion links and mentions rewritten to
// NoteForge [[wikilinks]]; headings, callouts, toggles, tables and lists are kept.
//
// Lazy: imported only by the Collections UI chunk.

import {
  isIsoDate,
  isSafeHttpUrl,
  removeFrontmatterProperty,
  setFrontmatterProperty as setProp,
} from './frontmatter.js';
import {
  RELATIONS_KEY,
  collectionMembers,
  createCollection,
  createView,
  frontmatterFor,
  listCollections,
  readCollection,
  schemaToYaml,
  starterViews,
} from './collections.js';

// --- CSV -----------------------------------------------------------------

/** RFC 4180 CSV parser: quoted fields, doubled quotes, embedded commas/newlines, CRLF, UTF-8 BOM. */
export function parseCsv(input) {
  const s = String(input ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (s[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && !field) quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}

/** Header + record objects keyed by column name (duplicate headers get " (2)" suffixes). */
export function csvRecords(input) {
  const [head = [], ...rows] = parseCsv(input);
  const seen = new Map();
  const headers = head.map((raw, i) => {
    const name = raw.trim() || 'Column ' + (i + 1);
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    return n > 1 ? name + ' (' + n + ')' : name;
  });
  return { headers, records: rows.map((cells) => Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']))) };
}

// --- value parsing -------------------------------------------------------

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => {
  const v = y + '-' + pad(m) + '-' + pad(d);
  return isIsoDate(v) ? v : null;
};

/** Notion date text -> YYYY-MM-DD (range start), or null. */
export function parseNotionDate(raw) {
  const v = String(raw ?? '')
    .trim()
    .split(/\s+(?:→|->)\s+/)[0];
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(v);
  if (m) return iso(m[1], m[2], m[3]);
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})/.exec(v);
  if (m && MONTHS.includes(m[1].toLowerCase())) return iso(m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, m[2]);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v);
  return m ? iso(m[3], m[1], m[2]) : null;
}

/** Notion date text that may be a range -> `2026-12-01/2026-12-05`, or one day, or null. */
export function parseNotionRange(raw) {
  const [start, end] = String(raw ?? '')
    .split(/\s+(?:→|->)\s+/)
    .map(parseNotionDate);
  return start && end && end > start ? start + '/' + end : start;
}

const CHECKED = /^(yes|true|checked|__yes__)$/i;
const isCheckboxText = (v) => CHECKED.test(v) || /^(no|false|unchecked|__no__)$/i.test(v);
const NUMBER_RE = /^-?\$?\s*(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?$/;
const splitList = (v) =>
  String(v ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

/** Notion page id from a URL or filename, lowercase 32-hex, or null. */
export function notionIdFrom(text) {
  const v = String(text ?? '');
  const dashed = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(v);
  if (dashed) return dashed[1].replace(/-/g, '').toLowerCase();
  const m = /([0-9a-f]{32})/i.exec(v.replace(/\.(md|html|csv)$/i, ''));
  return m ? m[1].toLowerCase() : null;
}

const RELATION_ITEM = /\((?:https?:\/\/[^)]*|[^\s()]*\.md)\)\s*$/;

/** "Page A (https://www.notion.so/Page-A-<id>), Page B (...)" -> [{title, id}], or null when not relation-shaped. */
export function parseRelationCell(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const out = [];
  for (let item of raw.split(/\)\s*,\s*(?=[^,]+?\()/).map((p) => p.trim())) {
    if (!item.endsWith(')')) item += ')';
    const open = item.lastIndexOf('(');
    const title = item.slice(0, open).trim();
    if (!RELATION_ITEM.test(item) || !title) return null;
    out.push({ title, id: notionIdFrom(item.slice(open + 1, -1)) });
  }
  return out;
}

const SELECT_NAMES = /^(status|lifecycle|priority|type|stage|state|health|focus|profile status)$/i;
const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b));

/**
 * Infer a column schema from CSV text. The title column is "Name", else the first
 * column. Types: boolean, number, date, url, relation, multi-select, select, status, text.
 */
export function inferSchema(headers, records, { titleColumn = null } = {}) {
  const title = titleColumn || (headers.includes('Name') ? 'Name' : headers[0]);
  const schema = [];
  for (const header of headers) {
    if (header === title || header === 'notion_id') continue;
    const values = records.map((r) => String(r[header] ?? '').trim()).filter(Boolean);
    const column = { name: header, type: 'text', options: [] };
    const selectType = /^status$/i.test(header) ? 'status' : 'select';
    const all = (fn) => values.every(fn);
    const distinct = new Set(values);
    if (!values.length) {
      if (SELECT_NAMES.test(header)) column.type = selectType;
    } else if (/^(created|last edited)( time)?$/i.test(header) && all(parseNotionDate)) {
      Object.assign(column, {
        type: 'date',
        notion_type: /created/i.test(header) ? 'created_time' : 'last_edited_time',
        read_only: true,
      });
    } else if (all(isCheckboxText) && distinct.size <= 2 && !all((v) => NUMBER_RE.test(v))) column.type = 'boolean';
    else if (all((v) => NUMBER_RE.test(v))) column.type = 'number';
    else if (all(parseNotionDate))
      column.type = values.some((v) => parseNotionRange(v)?.includes('/')) ? 'date-range' : 'date';
    else if (all(isSafeHttpUrl)) column.type = 'url';
    else if (
      all((v) => parseRelationCell(v)) &&
      values.some((v) => /\((https?:\/\/[^\s)]+|[^\s()]*\.md)\)\s*$/.test(v))
    )
      column.type = 'relation';
    else {
      const lists = values.map(splitList);
      const tokens = new Set(lists.flat());
      if (
        lists.some((l) => l.length > 1) &&
        tokens.size <= distinct.size &&
        tokens.size <= Math.max(3, values.length)
      ) {
        column.type = 'multi-select';
        column.options = sorted(tokens);
      } else if (
        SELECT_NAMES.test(header) ||
        (distinct.size < values.length && distinct.size <= Math.max(1, Math.min(25, Math.ceil(values.length / 2))))
      ) {
        column.type = selectType;
        column.options = sorted(distinct);
      }
    }
    schema.push(column);
  }
  return { titleColumn: title, schema };
}

/** Convert one CSV cell to the stored frontmatter value for its column. */
export function cellFromCsv(column, raw, relations = null) {
  const v = String(raw ?? '').trim();
  if (column.type === 'boolean') return v ? CHECKED.test(v) : null;
  if (!v) return null;
  if (column.type === 'number') {
    const n = Number(v.replace(/[$,%\s]/g, ''));
    return Number.isFinite(n) ? n : v;
  }
  if (column.type === 'date') return parseNotionDate(v) || v;
  if (column.type === 'date-range') return parseNotionRange(v) || v;
  if (column.type === 'multi-select') return splitList(v);
  if (column.type === 'relation') {
    const items = parseRelationCell(v) || splitList(v).map((title) => ({ title, id: null }));
    if (relations && items.some((i) => i.id))
      relations[column.name] = items.map((i) => ({ title: i.title, notion_id: i.id }));
    return items.map((i) => '[[' + i.title.replace(/[[\]]/g, '').replace(/\s*\|\s*/g, ' - ') + ']]');
  }
  return v;
}

// --- Markdown bodies -----------------------------------------------------

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const baseName = (s) =>
  String(s ?? '')
    .split(/[\\/]/)
    .pop();

/** Title of an exported Notion page file: "Page Title <32hex>.md" -> "Page Title". */
export function notionFileTitle(filename) {
  return decode(baseName(filename).replace(/\.(md|markdown|html)$/i, ''))
    .replace(/\s+[0-9a-f]{32}$/i, '')
    .trim();
}

const NOTION_URL = /^https?:\/\/(?:www\.)?(?:notion\.so|app\.notion\.com)\//i;
const EXPORTED = /[0-9a-f]{32}\.(md|markdown|html)$/i;
const clean = (label) =>
  label
    .replace(/[[\]]/g, '')
    .replace(/\s*\|\s*/g, ' - ')
    .trim();

/**
 * Rewrite Notion links and mentions to [[wikilinks]]: Markdown links to an exported
 * page ("<32hex>.md") or a Notion page URL become [[label]]; bare Notion page URLs
 * become [[Page Title]]. Code spans and fenced blocks are left alone.
 */
export function notionLinksToWikilinks(markdown, titlesById = new Map()) {
  let fence = false;
  const slugTitle = (href) => {
    const id = notionIdFrom(href);
    if (id && titlesById.has(id)) return titlesById.get(id);
    const last = decode(href.split(/[?#]/)[0]).split('/').filter(Boolean).pop() || '';
    return (
      last
        .replace(/\.(md|html)$/i, '')
        .replace(/[-\s]?[0-9a-f]{32}$/i, '')
        .replace(/-/g, ' ')
        .trim() || null
    );
  };
  return String(markdown ?? '')
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        return line;
      }
      if (fence) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) => {
          if (i % 2) return part;
          let out = part.replace(/(!?)\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g, (all, bang, label, href) => {
            if (bang || !(NOTION_URL.test(href) || EXPORTED.test(decode(href).split(/[?#]/)[0]))) return all;
            const target = clean(label) || slugTitle(href);
            return target ? '[[' + target + ']]' : all;
          });
          out = out.replace(
            /(^|[\s(])<?(https?:\/\/(?:www\.)?(?:notion\.so|app\.notion\.com)\/[^\s)<>\]]+)>?/g,
            (all, pre, href) => {
              const t = notionIdFrom(href) && slugTitle(href);
              return t ? pre + '[[' + clean(t) + ']]' : all;
            },
          );
          return out;
        })
        .join('');
    })
    .join('\n');
}

/** Split an exported Notion Markdown page into its title (first "# " heading) and body. */
export function splitNotionPage(markdown) {
  const lines = String(markdown ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  let i = 0;
  const skipBlank = () => {
    while (i < lines.length && !lines[i].trim()) i++;
  };
  skipBlank();
  let title = null;
  if (/^#\s+/.test(lines[i] ?? '')) title = lines[i++].replace(/^#\s+/, '').trim();
  // Notion repeats properties as "Key: value" lines right after the title; drop that block.
  skipBlank();
  const start = i;
  while (i < lines.length && /^[^:#\s][^:]{0,80}:\s?.*$/.test(lines[i]) && !/^(https?:|\[[^\]]+\]:)/i.test(lines[i]))
    i++;
  if (i === start || (i < lines.length && lines[i].trim())) i = start;
  return { title, body: lines.slice(i).join('\n').trim() };
}

// --- import --------------------------------------------------------------

/**
 * Import a Notion database export.
 * @param {any} db NoteForge Database
 * @param {{ csv: string, files?: {name: string, text: string}[], title?: string, source?: string, views?: object[] }} input
 */
export async function importNotionDatabase(db, { csv, files = [], title = '', source = '', views = null }) {
  const warnings = [];
  const { headers, records } = csvRecords(csv);
  if (!headers.length) throw new Error('The CSV file is empty.');
  const { titleColumn, schema } = inferSchema(headers, records);
  const collectionTitle =
    title ||
    baseName(source)
      .replace(/\.csv$/i, '')
      .replace(/\s+[0-9a-f]{32}(_all)?$/i, '')
      .trim() ||
    'Imported Notion database';

  const byId = new Map();
  const byTitle = new Map();
  const titlesById = new Map();
  const pages = files.filter((f) => /\.(md|markdown)$/i.test(f.name));
  for (const file of pages) {
    const entry = { ...file, page: splitNotionPage(file.text), id: notionIdFrom(file.name) };
    if (entry.id) {
      byId.set(entry.id, entry);
      titlesById.set(entry.id, entry.page.title || notionFileTitle(file.name));
    }
    for (const key of new Set(
      [notionFileTitle(file.name), entry.page.title].filter(Boolean).map((k) => k.toLowerCase()),
    ))
      byTitle.set(key, [...(byTitle.get(key) || []), entry]);
  }

  // Reuse an existing collection with the same title so re-imports update rows.
  const existing = (await listCollections(db)).find((c) => c.title.toLowerCase() === collectionTitle.toLowerCase());
  let collectionNote;
  let existingRows = [];
  if (existing) {
    collectionNote = db.getNote(existing.id);
    existingRows = (await collectionMembers(db, existing.id)).rows;
    const merged = [...existing.schema, ...schema.filter((c) => !existing.schema.some((e) => e.name === c.name))];
    if (merged.length !== existing.schema.length)
      db.saveNote(
        Note.fromJSON({
          ...collectionNote.toJSON(),
          content: await setProp(collectionNote.content, 'collection_schema', schemaToYaml(merged)),
        }),
      );
  } else {
    collectionNote = await createCollection(db, { title: collectionTitle, schema });
    for (const view of views || starterViews(schema, collectionTitle)) await createView(db, collectionNote.id, view);
  }
  const collection = await readCollection(db.getNote(collectionNote.id));
  const columns = new Map(collection.schema.map((c) => [c.name, c]));
  const summary = {
    collectionId: collectionNote.id,
    title: collectionNote.title,
    created: 0,
    updated: 0,
    skipped: 0,
    bodies: 0,
    warnings,
    columns: collection.schema.length,
  };
  const used = new Set();

  for (const record of records) {
    const rowTitle = String(record[titleColumn] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rowTitle) {
      summary.skipped++;
      warnings.push('Skipped a row with an empty ' + titleColumn + '.');
      continue;
    }
    const csvId = notionIdFrom(record.notion_id || '');
    let file = (csvId && byId.get(csvId)) || null;
    if (!file) {
      const candidates = (byTitle.get(rowTitle.toLowerCase()) || []).filter((e) => !used.has(e.name));
      if (candidates.length > 1)
        warnings.push('Several Markdown pages are titled "' + rowTitle + '"; used ' + candidates[0].name + '.');
      file = candidates[0] || null;
    }
    if (file) used.add(file.name);
    const notionId = file?.id || csvId || null;

    const relations = {};
    const fields = headers
      .filter((h) => h !== titleColumn && h !== 'notion_id')
      .map((h) => [h, cellFromCsv(columns.get(h) || { name: h, type: 'text' }, record[h], relations)]);
    if (notionId) fields.push(['notion_id', notionId]);
    fields.push(['notion_source', file?.name || source || 'csv']);
    if (Object.keys(relations).length) fields.push([RELATIONS_KEY, relations]);
    const body = file ? notionLinksToWikilinks(file.page.body, titlesById) : '';
    if (file) summary.bodies++;

    const match =
      (notionId && existingRows.find((r) => r.fields.notion_id === notionId)) ||
      existingRows.find((r) => r.title.toLowerCase() === rowTitle.toLowerCase());
    if (match) {
      const note = db.getNote(match.id);
      let content = note.content;
      for (const [k, v] of fields)
        content =
          v == null || (Array.isArray(v) && !v.length)
            ? await removeFrontmatterProperty(content, k)
            : await setProp(content, k, v);
      if (body) {
        const close = content.startsWith('---') ? content.search(/\n(---|\.\.\.)[ \t]*(\r?\n|$)/) : -1;
        const nl = close < 0 ? -1 : content.indexOf('\n', close + 1);
        content = content.slice(0, close < 0 ? 0 : nl < 0 ? content.length : nl + 1) + body + '\n';
      }
      if (content === note.content) summary.skipped++;
      else {
        db.saveNote(Note.fromJSON({ ...note.toJSON(), content }));
        summary.updated++;
      }
      continue;
    }
    try {
      const note = db.createNote({
        title: db.availableTitle(rowTitle),
        content: await frontmatterFor(fields, body ? body + '\n' : ''),
        parentId: collectionNote.id,
      });
      if (note.title !== rowTitle)
        warnings.push('"' + rowTitle + '" already exists elsewhere; imported as "' + note.title + '".');
      summary.created++;
    } catch (error) {
      summary.skipped++;
      warnings.push('Could not create "' + rowTitle + '": ' + error.message);
    }
  }
  for (const file of pages)
    if (!used.has(file.name)) warnings.push('Markdown page ' + file.name + ' matched no CSV row.');
  await db.flush();
  return summary;
}
