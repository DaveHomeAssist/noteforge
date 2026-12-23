// Typed property records (schema v7). A property record is `{ key, type, value }`:
// `value` is exactly the JSON reading of the note's YAML, and `type` is what that
// value is on its own. A collection column can declare a narrower type; readAs()
// applies it and reports a mismatch instead of changing the note.
// Contract: docs/architecture/record_model_v7.md.

import { isIsoDate, isSafeHttpUrl } from '../utils/frontmatter.js';

const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;
const LINK_RE = /^\s*\[\[[^[\]\n]+\]\]\s*$/;
const RANGE_RE = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/;
const PHONE_RE = /^\+?[\d\s().-]{5,}$/;

const isText = (value) => typeof value === 'string';
const isTextList = (value) => Array.isArray(value) && value.every(isText);
const oneOrMany = (test) => (value) => test(value) || (Array.isArray(value) && value.every(test));
const isFile = (value) =>
  (isText(value) && value.trim() !== '') ||
  (value !== null && typeof value === 'object' && !Array.isArray(value) && isText(value.url));

/** `2026-12-01/2026-12-05` (ISO 8601 interval) as `{ start, end }`, else null. */
export function readDateRange(value) {
  const match = RANGE_RE.exec(String(value ?? ''));
  if (!match || !isIsoDate(match[1]) || !isIsoDate(match[2]) || match[1] > match[2]) return null;
  return { start: match[1], end: match[2] };
}

export const writeDateRange = (start, end) => `${start}/${end}`;

const isLink = (value) => isText(value) && LINK_RE.test(value);

/** Every property type with the test its stored value must pass. Computed types
 * hold the last imported result, so any value is accepted and none is trusted. */
export const PROPERTY_TYPES = Object.freeze({
  text: isText,
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  checkbox: (value) => typeof value === 'boolean',
  date: (value) => isText(value) && isIsoDate(value),
  'date-range': (value) => readDateRange(value) !== null || (isText(value) && isIsoDate(value)),
  select: isText,
  status: isText,
  'multi-select': isTextList,
  url: (value) => isText(value) && isSafeHttpUrl(value),
  email: (value) => isText(value) && EMAIL_RE.test(value),
  phone: (value) => isText(value) && PHONE_RE.test(value.trim()),
  relation: oneOrMany(isLink),
  person: oneOrMany(isText),
  files: oneOrMany(isFile),
  icon: isText,
  rollup: () => true,
  formula: () => true,
  'created-time': () => true,
  'edited-time': () => true,
  json: () => true,
});

/** The type a value has without a declared column. */
export function inferType(key, value) {
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (Array.isArray(value)) {
    if (value.length && value.every(isLink)) return 'relation';
    return isTextList(value) ? 'multi-select' : 'json';
  }
  if (value === null) return 'text';
  if (!isText(value)) return 'json';
  if (isIsoDate(value)) return 'date';
  if (readDateRange(value)) return 'date-range';
  if (isLink(value)) return 'relation';
  if (isSafeHttpUrl(value)) return 'url';
  if (EMAIL_RE.test(value)) return 'email';
  if (key === 'icon') return 'icon';
  if (key === 'status') return 'status';
  return key === 'type' ? 'select' : 'text';
}

// Collection schemas (schema v6 frontmatter) and Notion exports name some types differently.
const DECLARED = {
  boolean: 'checkbox',
  people: 'person',
  phone_number: 'phone',
  created_time: 'created-time',
  last_edited_time: 'edited-time',
  date_range: 'date-range',
};

/** The record type a collection column declares. `notion_type` is the narrower name. */
export function declaredType(column) {
  for (const name of [column?.notion_type, column?.type]) {
    const type = DECLARED[name] ?? name;
    if (typeof type === 'string' && Object.hasOwn(PROPERTY_TYPES, type)) return type;
  }
  return 'text';
}

const isBlank = (value) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** Read one property as a declared type. A mismatch keeps the note's own value.
 * @returns {{key:string, type:string, value:unknown, problem?:string}} */
export function readAs(record, type) {
  const value = record?.value ?? null;
  const read = { key: record?.key ?? '', type, value };
  if (isBlank(value) || PROPERTY_TYPES[type]?.(value)) return read;
  return { ...read, problem: `Expected ${type}, found ${record.type}.` };
}

/** Note titles a relation value points at, in order. */
export function relationTargets(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    const match = isText(entry) && /^\s*\[\[([^\]|#]+)/.exec(entry);
    return match ? [match[1].trim()] : [];
  });
}
