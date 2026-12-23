// The one writer of typed properties: it reads a note's frontmatter bytes with
// the YAML adapter and stores what they say beside them. Kept apart from
// note-record.js so opening the app never loads the YAML parser.

import { parseFrontmatter } from '../utils/frontmatter.js';
import { inferType } from './property-types.js';

const NOT_JSON = Symbol('not JSON');

/** YAML value -> plain JSON, or NOT_JSON when JSON cannot hold it (.inf, .nan). */
function toJson(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NOT_JSON;
  if (Array.isArray(value)) {
    const items = value.map(toJson);
    return items.includes(NOT_JSON) ? NOT_JSON : items;
  }
  const entries = value instanceof Map ? [...value] : typeof value === 'object' ? Object.entries(value) : null;
  if (!entries) return NOT_JSON;
  const fields = entries.map(([key, entry]) => [String(key), toJson(entry)]);
  return fields.some(([, entry]) => entry === NOT_JSON) ? NOT_JSON : Object.fromEntries(fields);
}

/** Read frontmatter source into typed property records.
 * @param {string} src
 * @returns {Promise<{src:string, props:{key:string,type:string,value?:unknown}[], invalid?:string}>} */
export async function typeFrontmatter(src) {
  const parsed = await parseFrontmatter(src);
  if (parsed.status === 'invalid')
    return { src, props: [], invalid: String(parsed.diagnostics[0]?.code || 'invalid_yaml') };
  return {
    src,
    props: [...parsed.properties].map(([name, raw]) => {
      const key = String(name);
      const value = toJson(raw);
      return value === NOT_JSON ? { key, type: 'json' } : { key, type: inferType(key, value), value };
    }),
  };
}

/** Complete a record whose frontmatter changed. Already typed records return as they are. */
export async function typeRecord(record) {
  if (!record.front || record.front.props) return record;
  return { ...record, front: await typeFrontmatter(record.front.src) };
}
