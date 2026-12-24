// Format commands on Markdown source: bold, italic and the rest are markers in
// the text, so a command is a set of small edits to it. Nothing outside the
// selection's own marks is rewritten.

import { inlineTokens, walkTokens } from './inline.js';

/** Marker pairs each command writes. Reading accepts every spelling. */
export const MARKS = {
  strong: ['**', '**'],
  em: ['*', '*'],
  del: ['~~', '~~'],
  mark: ['==', '=='],
  u: ['<u>', '</u>'],
  code: ['`', '`'],
};
const TAG_KIND = { b: 'strong', strong: 'strong', i: 'em', em: 'em', s: 'del', del: 'del', mark: 'mark', u: 'u' };
export const kindOf = (token) => (token.type === 'tag' ? TAG_KIND[token.tag] : token.type);

const trimmed = (source, start, end) => {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(source[from])) from += 1;
  while (to > from && /\s/.test(source[to - 1])) to -= 1;
  return [from, to];
};

/** Marks of one kind that touch [start, end), outermost first. */
function touching(tokens, kind, start, end) {
  const found = [];
  walkTokens(tokens, (token) => {
    if (kindOf(token) === kind && token.start < end && token.end > start) found.push(token);
  });
  return found;
}

/** The stretches of text a reader sees, each with the marks it carries. */
function leaves(tokens, marks = []) {
  return tokens.flatMap((token) =>
    token.children && token.type !== 'image'
      ? leaves(token.children, [...marks, kindOf(token)])
      : [{ token, marks: token.type === 'code' ? [...marks, 'code'] : marks }],
  );
}

/** True when every visible character of the range already has the mark. */
export function hasMark(source, start, end, kind) {
  const tokens = inlineTokens(source);
  if (start === end) return touching(tokens, kind, start, start + 1).some((token) => token.start < start);
  const seen = leaves(tokens).filter(
    ({ token }) =>
      token.start < end &&
      token.end > start &&
      source.slice(Math.max(start, token.start), Math.min(end, token.end)).trim(),
  );
  return seen.length > 0 && seen.every(({ marks }) => marks.includes(kind));
}

/** Apply edits [start, end, text] and carry the selection along. */
function apply(source, edits, start, end) {
  let text = '';
  let done = 0;
  let from = start;
  let to = end;
  for (const [a, b, insert, side] of edits.sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    text += source.slice(done, a) + insert;
    done = b;
    const shift = insert.length - (b - a);
    // An insertion at the very start of the selection goes before it, one at the end after it.
    if (b <= start && !(a === b && a === start && side === 'close')) from += shift;
    else if (a < start) from += insert.length - (start - a);
    if (b < end || (b === end && (a !== b || side !== 'close'))) to += shift;
    else if (a < end) to += insert.length - (end - a);
  }
  return { text: text + source.slice(done), start: from, end: to };
}

/** Grow a range so it never cuts a mark in two; code, links' addresses and wikilinks are one piece. */
function whole(tokens, start, end, atoms = false) {
  let from = start;
  let to = end;
  walkTokens(tokens, (token) => {
    const atom = !token.children && token.type !== 'text';
    const inner = token.children && from >= token.from && to <= token.to;
    if (inner || token.type === 'text' || (atoms && !atom)) return;
    if (token.start < to && token.end > from && (atom || from < token.from || to > token.to)) {
      if (from > token.start && (atom || from < token.from)) from = token.start;
      if (to < token.end && (atom || to > token.to)) to = token.end;
    }
  });
  return [from, to];
}

/** Stretches of [start, end) that can each be wrapped without crossing another mark. */
function stretches(tokens, start, end) {
  const out = [];
  let open = null;
  const close = () => {
    if (open) out.push(open);
    open = null;
  };
  for (const token of tokens) {
    if (token.end <= start || token.start >= end) continue;
    if (token.children && token.type !== 'image' && (start > token.start || end < token.end)) {
      close();
      out.push(...stretches(token.children, Math.max(start, token.from), Math.min(end, token.to)));
      continue;
    }
    const from = Math.max(start, token.start);
    const to = Math.min(end, token.end);
    if (open) open[1] = to;
    else open = [from, to];
  }
  close();
  return out;
}

function remove(source, tokens, start, end, kind) {
  const edits = [];
  const [from, to] = [start, end];
  for (const token of touching(tokens, kind, start, end)) {
    const open = source.slice(token.start, token.from);
    const close = source.slice(token.to, token.end);
    let left = Math.max(from, token.from);
    let right = Math.min(to, token.to);
    if (kind === 'code') [left, right] = [token.from, token.to];
    // A cut inside another mark moves out to its edge, so no two marks cross.
    walkTokens(token.children ?? [], (child) => {
      if (child.type === 'text' || kindOf(child) === kind) return;
      if (child.start < left && child.end > left) left = child.start;
      if (child.start < right && child.end > right) right = child.end;
    });
    const before = source.slice(token.from, left);
    const after = source.slice(right, token.to);
    edits.push([token.start, token.from, before.trim() ? open : '']);
    if (before.trim())
      edits.push([
        left - (before.length - before.trimEnd().length),
        left - (before.length - before.trimEnd().length),
        close,
      ]);
    if (after.trim())
      edits.push([
        right + (after.length - after.trimStart().length),
        right + (after.length - after.trimStart().length),
        open,
      ]);
    edits.push([token.to, token.end, after.trim() ? close : '']);
  }
  return apply(source, edits, from, to);
}

function add(source, tokens, start, end, kind) {
  const [open, close] = MARKS[kind];
  if (kind === 'code') {
    const [from, to] = whole(tokens, start, end);
    const inner = source.slice(from, to);
    let fence = '`';
    while (inner.includes(fence)) fence += '`';
    const pad = inner.startsWith('`') || inner.endsWith('`') ? ' ' : '';
    return apply(
      source,
      [
        [from, from, fence + pad, 'open'],
        [to, to, pad + fence, 'close'],
      ],
      from,
      to,
    );
  }
  // Marks of this kind inside or across the range melt into the new one.
  let [from, to] = whole(tokens, start, end, true);
  const same = touching(tokens, kind, start, end);
  for (const token of same) {
    from = Math.min(from, token.start);
    to = Math.max(to, token.end);
  }
  const edits = same.flatMap((token) => [
    [token.start, token.from, ''],
    [token.to, token.end, ''],
  ]);
  const bare = apply(source, edits, from, to);
  const range = trimmed(bare.text, bare.start, bare.end);
  const marks = stretches(inlineTokens(bare.text), ...range).flatMap(([a, b]) => {
    const [x, y] = trimmed(bare.text, a, b);
    return x < y
      ? [
          [x, x, open, 'open'],
          [y, y, close, 'close'],
        ]
      : [];
  });
  return apply(bare.text, marks, ...range);
}

/** Turn a mark on or off over [start, end). Returns the new text and selection.
 * `on` forces one direction, for a range over many blocks.
 * @param {string} source @param {number} start @param {number} end @param {string} kind
 * @param {{on?:boolean}} [options] */
export function toggleMark(source, start, end, kind, options = {}) {
  if (start === end) return toggleAtCaret(source, start, kind);
  const range = trimmed(source, start, end);
  if (range[0] >= range[1]) return { text: source, start, end };
  const active = hasMark(source, ...range, kind);
  if (active === (options.on ?? !active)) return { text: source, start, end };
  const tokens = inlineTokens(source);
  const next = active ? remove(source, tokens, ...range, kind) : add(source, tokens, ...range, kind);
  // Loose markers in the note can pair with new ones. Then the text would change, so do nothing.
  return reads(next.text) === reads(source) ? next : { text: source, start, end };
}

const reads = (source) =>
  leaves(inlineTokens(source))
    .map(({ token }) => source.slice(token.from, token.to))
    .join('');

function toggleAtCaret(source, caret, kind) {
  const [open, close] = MARKS[kind];
  // An empty pair, or the end of a mark: step out of it.
  if (source.slice(caret - open.length, caret) === open && source.startsWith(close, caret))
    return {
      text: source.slice(0, caret - open.length) + source.slice(caret + close.length),
      start: caret - open.length,
      end: caret - open.length,
    };
  const [token] = touching(inlineTokens(source), kind, caret, caret + 1).filter((mark) => mark.start < caret);
  if (token && caret === token.to) return { text: source, start: token.end, end: token.end };
  if (token) return remove(source, [token], caret, caret, kind);
  return {
    text: source.slice(0, caret) + open + close + source.slice(caret),
    start: caret + open.length,
    end: caret + open.length,
  };
}

/** Make the selection a link; an address in it becomes the target. The returned
 * selection is the part still to type. */
export function addLink(source, start, end, href = '') {
  const tokens = inlineTokens(source);
  const [from, to] = start === end ? [start, end] : whole(tokens, ...trimmed(source, start, end));
  const chosen = source.slice(from, to);
  const address = /^(?:https?:\/\/|mailto:|www\.)\S+$/i.test(chosen);
  const target = (address ? chosen : href).replace(/[()\s]/g, encodeURIComponent);
  const label = address ? '' : chosen;
  const text = `${source.slice(0, from)}[${label}](${target})${source.slice(to)}`;
  const caret = label ? from + label.length + 3 + target.length : from + 1;
  return { text, start: caret, end: caret };
}
