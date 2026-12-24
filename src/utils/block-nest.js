// Blocks that hold other blocks. In the note a callout, a quote, a toggle, columns
// and the indented lines under a list item are plain Markdown; this file says where
// their inside starts and ends. The editor opens each inside as blocks of its own,
// so nesting goes as deep as the text does. Rules: docs/spec/nfm.md section 21.
//
// blocks.js reads a columns block, or what stands under a list item, as several flat
// blocks. foldBlocks() puts those back together as one `raw` block for the editor
// and keeps its exact source, so storage and older versions never see a new type.

import { LIST_TYPES, parse } from './blocks.js';

export const CALLOUT_KINDS = ['note', 'tip', 'info', 'important', 'warning', 'caution'];
const CALLOUT = /^\[!(\w+)\]([ \t]*\n?)/;
const TOGGLE =
  /^(<details(?:\s[^>]*)?>[ \t]*\n[ \t]*<summary>)([^<\n]*)(<\/summary>[ \t]*)(?:\n([\s\S]*))?\n([ \t]*<\/details>[ \t]*)$/i;
const COLUMNS = /^:::[ \t]*columns[ \t]*$/;
const COLUMN = /^:::[ \t]*column[ \t]*$/;
const CLOSE = /^:::[ \t]*$/;
const FENCE = /^```/;

/** @typedef {{kind:string, parts:string[], title?:string, callout?:string, open?:boolean,
 *   build:(parts:string[], change?:{title?:string, callout?:string})=>string}} Nest */

const plainParagraph = (text) => {
  const blocks = parse(text);
  return blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].meta?.blockId;
};

/** How the `<details>` lines of a text pair up: 'whole' when the last closes the first. */
function detailsShape(text) {
  let depth = 0;
  let early = false;
  let stray = false;
  outsideCode(text, (line) => {
    if (/^\s*<details(?:\s[^>]*)?>\s*$/i.test(line)) depth += 1;
    else if (/^\s*<\/details>\s*$/i.test(line)) depth -= 1;
    else early ||= depth <= 0;
    stray ||= depth < 0;
    return line;
  });
  return depth || stray ? 'broken' : early ? 'paired' : 'whole';
}

/** Text to put inside a block. A stray toggle tag typed there would reach outside, so it becomes text. */
const contained = (text) =>
  detailsShape(text) === 'broken'
    ? outsideCode(text, (line) => line.replace(/^(\s*)<(?=\/?details)/i, '$1&lt;'))
    : text;

/** Text without its outer blank lines, and those lines. */
function trimLines(text) {
  const inner = text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
  if (!inner.trim()) return { lead: '\n', inner: '', tail: '\n\n' };
  const at = text.indexOf(inner);
  return { lead: text.slice(0, at), inner, tail: text.slice(at + inner.length) };
}

const indented = (text, column) => contained(text).replace(/^(?=[^\n])/gm, ' '.repeat(column));

/** Lines of `text` outside code blocks, changed by `edit`. */
function outsideCode(text, edit) {
  let code = false;
  return text
    .split('\n')
    .map((line) => {
      if (FENCE.test(line)) code = !code;
      else if (!code) return edit(line);
      return line;
    })
    .join('\n');
}

/** The lines between column markers, or null when `text` is not one whole columns block. */
function readColumns(text) {
  const lines = text.split('\n');
  if (!COLUMNS.test(lines[0]) || !CLOSE.test(lines.at(-1))) return null;
  const parts = [];
  let code = false;
  for (const line of lines.slice(1, -1)) {
    if (FENCE.test(line)) code = !code;
    if (!code && CLOSE.test(line)) return null;
    if (!code && COLUMN.test(line)) parts.push({ marker: line, lines: [] });
    else if (parts.length) parts.at(-1).lines.push(line);
    else if (line.trim()) return null;
  }
  return code || !parts.length ? null : parts;
}

/** Columns that start on line `at`: the lines of each, and the line after the last. */
export function columnsAt(lines, at) {
  if (!COLUMNS.test(lines[at])) return null;
  let code = false;
  for (let end = at + 1; end < lines.length; end += 1) {
    if (FENCE.test(lines[end])) code = !code;
    if (code || !CLOSE.test(lines[end])) continue;
    const parts = readColumns(lines.slice(at, end + 1).join('\n'));
    return parts && { parts: parts.map((part) => part.lines), end: end + 1 };
  }
  return null;
}

export const makeCallout = (text, kind = 'note') => `[!${kind}]${plainParagraph(text) ? ' ' : '\n'}${text}`;
export const makeToggle = (title, text = '', open = false) =>
  `<details${open ? ' open' : ''}>\n<summary>${encodeTitle(title)}</summary>\n\n${text}\n\n</details>`;
export const makeColumns = (parts) => `::: columns\n\n${parts.map((part) => `::: column\n\n${part}\n\n`).join('')}:::`;

const encodeTitle = (title) =>
  title
    .replace(/\s+/g, ' ')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
const decodeTitle = (title) => title.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const spaces = (line) => /^ */.exec(line)[0].length;
/** `inner` as the block that stands under a list item, indented to the item's text. */
export function makeUnder(owner, inner, number = 1) {
  const of = owner.meta?.indent || 0;
  const under = of * 2 + (owner.type === 'numbered' ? String(number).length + 2 : 2);
  return { type: 'raw', text: indented(inner, under), meta: { under, of } };
}

/** What a block holds, or null for a block without children.
 * @param {any} block @returns {Nest|null} */
export function nestOf(block) {
  const { type, text } = block;
  const known = read.get(block);
  if (known?.type === type && known.text === text) return known.nest;
  const nest = readNest(block);
  read.set(block, { type, text, nest });
  if (!nest) return null;
  const build = nest.build;
  const same = (parts) => parts.length === nest.parts.length && parts.every((part, i) => part === nest.parts[i]);
  // Nothing changed inside: the block keeps the bytes it was read with.
  nest.build = (parts, change) => (!change && same(parts) ? text : build(parts, change));
  return nest;
}
const read = new WeakMap();

/** @param {any} block @returns {Nest|null} */
function readNest(block) {
  const { type, text = '' } = block;
  if (type === 'quote') {
    const head = CALLOUT.exec(text);
    const kind = head?.[1].toLowerCase();
    if (head && CALLOUT_KINDS.includes(kind))
      return {
        kind: 'callout',
        callout: kind,
        parts: [text.slice(head[0].length)],
        build([inner], { callout } = {}) {
          const marker = callout && callout !== kind ? callout : head[1];
          const space = head[2].includes('\n') || !inner || plainParagraph(inner) ? head[2] || ' ' : '\n';
          return `[!${marker}]${space}${inner}`;
        },
      };
    return plainParagraph(text) || !text ? null : { kind: 'quote', parts: [text], build: ([inner]) => inner };
  }
  if (type !== 'raw') return null;
  if (block.meta?.under !== undefined) {
    const column = block.meta.under;
    return {
      kind: 'under',
      parts: [text.replace(new RegExp(`^ {1,${column}}`, 'gm'), '')],
      build: ([inner]) => indented(inner, column),
    };
  }
  const toggle = TOGGLE.exec(text);
  if (toggle && detailsShape(text) === 'whole') {
    const { lead, inner, tail } = trimLines(`${toggle[4] ?? ''}\n`);
    return {
      kind: 'toggle',
      title: decodeTitle(toggle[2]),
      open: /^<details[^>]*\sopen\b/i.test(toggle[1]),
      parts: [inner],
      build([next], { title } = {}) {
        const name = title === undefined ? toggle[2] : encodeTitle(title);
        return `${toggle[1]}${name}${toggle[3]}\n${lead}${contained(next)}${tail}${toggle[5]}`;
      },
    };
  }
  const columns = COLUMNS.test(text.split('\n', 1)[0]) ? readColumns(text) : null;
  if (!columns) return null;
  const spaced = columns.map(({ marker, lines }) => ({ marker, ...trimLines(`${lines.join('\n')}\n`) }));
  const lines = text.split('\n');
  const head = `${lines
    .slice(
      0,
      lines.findIndex((line) => COLUMN.test(line)),
    )
    .join('\n')}\n`;
  return {
    kind: 'columns',
    parts: spaced.map((part) => part.inner),
    build: (parts) =>
      head +
      parts
        .map((inner, i) => {
          const { marker, lead, tail } = spaced[i] ?? { marker: '::: column', lead: '\n', tail: '\n\n' };
          return `${marker}\n${lead}${outsideCode(contained(inner), (line) => (/^:::/.test(line) ? `\\${line}` : line))}${tail}`;
        })
        .join('') +
      lines.at(-1),
  };
}

/** Where a columns block that starts at `from` ends, or -1. */
function columnsEnd(texts, from) {
  if (!COLUMNS.test(texts[from].split('\n', 1)[0])) return -1;
  let code = false;
  let columns = 0;
  for (let i = from; i < texts.length; i += 1) {
    const lines = texts[i].split('\n');
    for (const [at, line] of lines.entries()) {
      if (FENCE.test(line)) code = !code;
      else if (code) continue;
      else if (COLUMN.test(line)) columns += 1;
      else if (CLOSE.test(line)) return columns && at === lines.length - 1 ? i : -1;
      else if (!columns && line.trim() && !(i === from && !at)) return -1;
    }
  }
  return -1;
}

/** The last block of the run at `at` that stands under a list item, and its indentation. */
function underEnd(blocks, texts, at) {
  let base = 0;
  let end = -1;
  let code = false;
  for (let i = at; i < blocks.length; i += 1) {
    if (!code && LIST_TYPES.has(blocks[i].type)) break;
    const lines = texts[i].split('\n').filter((line) => line.trim());
    base ||= spaces(lines[0] ?? '');
    if (base < 2 || !lines.every((line) => spaces(line) >= base)) break;
    for (const line of lines) if (FENCE.test(line.slice(base))) code = !code;
    if (!code) end = i;
  }
  return { end, base };
}

/** Join the flat blocks of columns and of list item children.
 * @param {any[]} blocks blocks as parse() read them
 * @param {{gap:string, text:string}[]} parts the source of each, from projectParts()
 * @param {(joined:any, first:number, source:string)=>any} join */
export function foldBlocks(blocks, parts, join) {
  const texts = parts.map((part) => part.text.replace(/\r\n?/g, '\n'));
  const out = [];
  const take = (from, to, meta) => {
    const source = parts
      .slice(from, to + 1)
      .map((part, i) => (i ? part.gap : '') + part.text)
      .join('');
    out.push(join({ type: 'raw', text: source.replace(/\r\n?/g, '\n'), meta }, from, source));
    return to;
  };
  let levels = []; // the list items a next line could stand under
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (LIST_TYPES.has(block.type)) {
      const level = block.meta?.indent || 0;
      levels = [...levels.filter((other) => other < level), level];
      out.push(block);
      continue;
    }
    if (levels.length) {
      const { end, base } = underEnd(blocks, texts, i);
      const of = levels.filter((level) => level * 2 + 2 <= base).at(-1);
      if (end >= i && of !== undefined) {
        levels = levels.filter((level) => level <= of);
        i = take(i, end, { under: base, of });
        continue;
      }
      levels = [];
    }
    const columns = block.type === 'paragraph' ? columnsEnd(texts, i) : -1;
    if (columns >= 0) i = take(i, columns, {});
    else out.push(block);
  }
  return out;
}

/** The list item that a block with `meta.of` stands under. */
export function ownerOf(blocks, index) {
  const { of } = blocks[index].meta;
  for (let i = index - 1; i >= 0; i -= 1) {
    const { type, meta } = blocks[i];
    if (LIST_TYPES.has(type)) {
      if ((meta?.indent || 0) <= of) return blocks[i];
    } else if (meta?.under === undefined) return null;
  }
  return null;
}

/** Whether a note could hold something foldBlocks() joins. */
export const mayFold = (markdown) => /^(?:::: *columns| {2,}\S)/m.test(markdown);

/** Numbers for the numbered items of a list, counted past what stands under them and
 * past deeper lists. An item after a blank line goes on where the author's number says so. */
export function listNumbers(blocks) {
  const numbers = new Map();
  let counts = [];
  for (const block of blocks) {
    if (block.meta?.under !== undefined) continue;
    if (!LIST_TYPES.has(block.type)) {
      counts = [];
      continue;
    }
    const indent = block.meta?.indent || 0;
    counts.length = Math.min(counts.length, indent + 1);
    if (block.type !== 'numbered') {
      counts[indent] = 0;
      continue;
    }
    const written = Number(/^\s*(\d+)\./.exec(block.origin?.raw ?? '')?.[1]);
    const next = (counts[indent] || 0) + 1;
    counts[indent] = block.meta?.blankBefore && written !== next ? 1 : next;
    numbers.set(block.id, counts[indent]);
  }
  return numbers;
}
