// Lossless leading-frontmatter boundary and the only adapter allowed to load
// yaml.js. Recognition stays synchronous and tiny for the editor; parsing and
// editing are lazy, so they never join the app shell. An edit changes the lines of
// its own property only.

import { splitFrontmatterSource } from './frontmatter-boundary.js';
export { splitFrontmatterSource } from './frontmatter-boundary.js';

export const MAX_FRONTMATTER_BYTES = 262_144;
export const FRONTMATTER_MIGRATION_VERSION = 1;

const KEY_RE = /^[^\r\n]{1,128}$/u;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class FrontmatterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FrontmatterError';
    this.code = code;
    Object.assign(this, details);
  }
}

let yamlModule;
export const loadYaml = () => (yamlModule ||= import('./yaml.js'));

const diagnostic = (code, message, { line, column } = { line: 1, column: 1 }) =>
  Object.freeze({ code, message, line, column });
const yamlText = (split) => split.yaml.replace(/\r\n/g, '\n');

/** Parse a recognized leading document without interpreting custom tags. */
export async function parseFrontmatter(markdown) {
  const split = splitFrontmatterSource(markdown);
  return parseSplit(split, split.hasFrontmatter ? await loadYaml() : null);
}

/** Load the YAML parser once and return a synchronous parseFrontmatter(). */
export async function frontmatterReader() {
  const yaml = await loadYaml();
  return (markdown) => parseSplit(splitFrontmatterSource(markdown), yaml);
}

function parseSplit(split, yaml) {
  const result = (status, properties = new Map(), diagnostics = []) =>
    Object.freeze({ status, split, properties, diagnostics });
  if (!split.hasFrontmatter) return result('none');
  if (split.raw.length > MAX_FRONTMATTER_BYTES)
    return result('invalid', undefined, [
      diagnostic('frontmatter_too_large', `Frontmatter exceeds ${MAX_FRONTMATTER_BYTES.toLocaleString()} bytes.`),
    ]);
  const source = yamlText(split);
  try {
    // Maps keep prototype-shaped keys away from object prototypes; the alias cap
    // bounds how far aliases can expand.
    const { value } = yaml.readYaml(source, { maxAliasCount: 20 });
    if (value === null || value instanceof Map) return result('valid', value ?? undefined);
    return result('invalid', undefined, [
      diagnostic('mapping_required', 'Frontmatter must be a YAML mapping of property names to values.'),
    ]);
  } catch (error) {
    if (!(error instanceof yaml.YamlError)) throw error;
    return result('invalid', undefined, [diagnostic(error.code, error.message, yaml.placeOf(source, error.pos))]);
  }
}

export function isSafeHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isIsoDate(value) {
  if (!DATE_RE.test(String(value))) return false;
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** Validate/coerce one UI-supported property type. */
export function normalizePropertyValue(type, raw) {
  switch (type) {
    case 'text':
    case 'select':
      return String(raw ?? '');
    case 'number': {
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new FrontmatterError('invalid_number', 'Enter a finite number.');
      return value;
    }
    case 'boolean':
      if (raw === true || raw === 'true') return true;
      if (raw === false || raw === 'false') return false;
      throw new FrontmatterError('invalid_boolean', 'Choose true or false.');
    case 'date':
      if (!isIsoDate(raw)) throw new FrontmatterError('invalid_date', 'Enter a real date in YYYY-MM-DD form.');
      return String(raw);
    case 'url':
      if (!isSafeHttpUrl(raw)) throw new FrontmatterError('unsafe_url', 'Only HTTP and HTTPS URLs are allowed.');
      return String(raw);
    case 'multi-select':
      return [
        ...new Set(
          (Array.isArray(raw) ? raw : String(raw ?? '').split(','))
            .map((value) => String(value).trim())
            .filter(Boolean),
        ),
      ];
    default:
      throw new FrontmatterError('unsupported_type', `Unsupported property type: ${type}.`);
  }
}

export function inferPropertyType(value, key = '') {
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) return 'multi-select';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (typeof value === 'string' && isIsoDate(value)) return 'date';
  if (typeof value === 'string' && isSafeHttpUrl(value)) return 'url';
  if (typeof value === 'string') return key === 'status' || key === 'type' ? 'select' : 'text';
  return 'unsupported';
}

function composeSource(parsed, yamlText) {
  const { split } = parsed;
  const newline = split.newline || '\n';
  const normalized = String(yamlText)
    .replace(/\r?\n/g, newline)
    .replace(new RegExp(`${newline.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}$`), '');
  return `---${newline}${normalized}${normalized ? newline : ''}${split.closing || '---'}${split.separator || newline}${split.body}`;
}

/** Mutate one YAML node while leaving every body byte untouched. */
export async function setFrontmatterProperty(markdown, key, value, { type = null } = {}) {
  const property = String(key ?? '').trim();
  if (!KEY_RE.test(property))
    throw new FrontmatterError('invalid_key', 'Property names must be 1–128 characters on one line.');
  const parsed = await parseFrontmatter(markdown);
  if (parsed.status === 'invalid')
    throw new FrontmatterError('invalid_yaml', parsed.diagnostics[0]?.message || 'Frontmatter is invalid.', {
      diagnostics: parsed.diagnostics,
    });
  const normalized = type ? normalizePropertyValue(type, value) : value;
  if (
    property === 'noteforge_id' &&
    parsed.status === 'valid' &&
    parsed.properties.has(property) &&
    parsed.properties.get(property) !== normalized
  ) {
    throw new FrontmatterError('immutable_property', 'noteforge_id is immutable in the property editor.');
  }

  const { editYaml } = await loadYaml();
  const base =
    parsed.status === 'valid'
      ? parsed
      : {
          ...parsed,
          split: { ...parsed.split, closing: '---', separator: parsed.split.newline, body: parsed.split.body },
        };
  const source = parsed.status === 'valid' ? yamlText(parsed.split) : '';
  return composeSource(base, editYaml(source, property, normalized ?? null));
}

/** `repair` lets Structure Health take a duplicated identity off the later note; nothing else may. */
export async function removeFrontmatterProperty(markdown, key, { repair = false } = {}) {
  const property = String(key ?? '').trim();
  if (property === 'noteforge_id' && !repair)
    throw new FrontmatterError('immutable_property', 'noteforge_id is immutable in the property editor.');
  const parsed = await parseFrontmatter(markdown);
  if (parsed.status !== 'valid') {
    if (parsed.status === 'none') return String(markdown ?? '');
    throw new FrontmatterError('invalid_yaml', parsed.diagnostics[0]?.message || 'Frontmatter is invalid.', {
      diagnostics: parsed.diagnostics,
    });
  }
  if (!parsed.properties.has(property)) return String(markdown ?? '');
  const { editYaml } = await loadYaml();
  return composeSource(parsed, editYaml(yamlText(parsed.split), property, undefined));
}

/** Rename one property where it stands, keeping its value, position and comments. */
export async function renameFrontmatterProperty(markdown, from, to) {
  const property = String(to ?? '').trim();
  if (!KEY_RE.test(property))
    throw new FrontmatterError('invalid_key', 'Property names must be 1–128 characters on one line.');
  const parsed = await parseFrontmatter(markdown);
  if (parsed.status !== 'valid' || !parsed.properties.has(from)) return String(markdown ?? '');
  if (parsed.properties.has(property))
    throw new FrontmatterError('duplicate_key', `A property named ${property} already exists.`);
  const { editYaml } = await loadYaml();
  return composeSource(parsed, editYaml(yamlText(parsed.split), from, null, { rename: property }));
}

export function aliasesFromProperties(properties) {
  const value = properties instanceof Map ? properties.get('aliases') : null;
  if (value === undefined) return { valid: true, present: false, aliases: [] };
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    return { valid: false, present: true, aliases: [] };
  }
  return { valid: true, present: true, aliases: value };
}

/** Flat, normalized derived values used only by the search index. */
export function propertySearchIndex(properties) {
  const index = new Map();
  let visited = 0;
  const flatten = (value, depth = 0) => {
    if (++visited > 1_000 || depth > 5) return [];
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap((entry) => flatten(entry, depth + 1));
    if (value instanceof Map) return [...value.values()].flatMap((entry) => flatten(entry, depth + 1));
    if (typeof value === 'object') return Object.values(value).flatMap((entry) => flatten(entry, depth + 1));
    return [String(value).normalize('NFKC').trim().toLowerCase()].filter(Boolean);
  };
  for (const [key, value] of properties instanceof Map ? properties : []) {
    index.set(String(key).normalize('NFKC').trim().toLowerCase(), flatten(value));
  }
  return index;
}
