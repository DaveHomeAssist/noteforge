// The inline half of NoteForge Flavored Markdown: one tokenizer that says which
// bytes of a line are bold, a link, code and so on. Everything that shows or
// changes inline formatting reads these tokens: rendered HTML
// (markdown-html.js), the block being edited (live-text.js) and the format
// commands (inline-format.js). Rules: docs/spec/nfm.md section 19.
//
// Every token keeps its place in the source: [start, end) is the whole token and
// [from, to) what stands between its markers. Children cover [from, to) without
// a gap, so the source can always be put back together from them.

import { parseWikilinks } from './wikilinks.js';

/** @typedef {{type:string, start:number, end:number, from:number, to:number,
 *   children?:InlineToken[], href?:string, title?:string|null, tag?:string, link?:any}} InlineToken */

const PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/iy;
const TAG =
  /<(?:\/[a-z][a-z\d-]*\s*|[a-z][a-z\d-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?|!--[\s\S]*?--|\?[\s\S]*?\?|![a-z][^>]*)>/iy;
const AUTOLINK = /<([a-z][a-z\d+.-]{1,31}:[^\s<>]*|[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+)>/iy;
const URL = /(?:(?:https?|ftp):\/\/|www\.)[a-z\d-][^\s<]*/iy;
const MAIL = /[\w.+-]+$/;
const MAIL_HOST = /@[\w-]+(?:\.[\w-]*[a-z\d])+(?![-_])/iy;
const TAGS = new Set(['u', 'mark', 'kbd', 'sub', 'sup', 'b', 'i', 's', 'strong', 'em', 'del']);
const RUN_TYPE = { '~': 'del', '=': 'mark' };

const at = (re, source, index) => {
  re.lastIndex = index;
  return re.exec(source);
};

const space = (char) => char === '' || /\s/.test(char);
const punctuation = (char) => char !== '' && (PUNCT.test(char) || /[\p{P}\p{S}]/u.test(char));

function destination(source, index) {
  let i = index;
  const skip = () => {
    while (i < source.length && /\s/.test(source[i])) i += 1;
  };
  skip();
  const start = i;
  let href;
  if (source[i] === '<') {
    const match = at(/<((?:\\.|[^\\<>\n])*)>/y, source, i);
    if (!match) return null;
    href = match[1];
    i += match[0].length;
  } else {
    let depth = 0;
    for (; i < source.length && !/\s/.test(source[i]); i += 1) {
      if (source[i] === '\\' && PUNCT.test(source[i + 1] ?? '')) i += 1;
      else if (source[i] === '(') depth += 1;
      else if (source[i] === ')' && --depth < 0) break;
    }
    if (depth > 0) return null;
    href = source.slice(start, i);
  }
  let title = null;
  const before = i;
  skip();
  if (i > before && /["'(]/.test(source[i] ?? '')) {
    const match = at(/"((?:\\.|[^\\"])*)"|'((?:\\.|[^\\'])*)'|\(((?:\\.|[^\\()])*)\)/y, source, i);
    if (!match) return null;
    title = unescaped(match[1] ?? match[2] ?? match[3]);
    i += match[0].length;
    skip();
  }
  return source[i] === ')' ? { href: unescaped(href), title, end: i + 1 } : null;
}

const unescaped = (text) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/** A bare address keeps neither the sentence's punctuation nor its closing bracket. */
function trimUrl(raw) {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (/[?!.,:*_'"~]/.test(last)) url = url.slice(0, -1);
    else if (last === ')' && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
    else if (last === ';') url = url.replace(/&[a-z\d]+;$|;$/i, '');
    else return url;
  }
}

/** Pair runs of * _ ~ = by the CommonMark rules, turning pairs into tokens. */
function pairRuns(list) {
  for (let c = 0; c < list.length; c += 1) {
    const closer = list[c];
    if (closer.type !== 'run' || !closer.closes) continue;
    for (let o = c - 1; o >= 0; o -= 1) {
      const opener = list[o];
      if (opener.type !== 'run' || opener.char !== closer.char || !opener.opens) continue;
      const left = opener.end - opener.start;
      const right = closer.end - closer.start;
      let size = 1;
      if (RUN_TYPE[closer.char]) {
        if (left !== right) continue;
        size = left;
      } else {
        const both = (opener.closes || closer.opens) && (opener.size + closer.size) % 3 === 0;
        if (both && (opener.size % 3 || closer.size % 3)) continue;
        size = left > 1 && right > 1 ? 2 : 1;
      }
      const token = {
        type: RUN_TYPE[closer.char] ?? (size === 2 ? 'strong' : 'em'),
        start: opener.end - size,
        end: closer.start + size,
        from: opener.end,
        to: closer.start,
        children: tidy(list.slice(o + 1, c).map(settle)),
      };
      opener.end -= size;
      closer.start += size;
      const kept = opener.end > opener.start ? 1 : 0;
      list.splice(o + kept, c - o - kept, token);
      c = o + kept + 1; // the closer
      if (closer.start === closer.end) {
        list.splice(c, 1);
        c -= 1;
      } else c -= 1; // the rest of it may close something further left
      break;
    }
  }
  return list.map(settle);
}

/** A run that paired with nothing is text. */
const settle = (token) =>
  token.type === 'run' ? { type: 'text', start: token.start, end: token.end, from: token.start, to: token.end } : token;

/** Join neighbouring text, and turn <u>…</u> and its kind into one token with children. */
function tidy(list) {
  const out = [];
  for (const token of list) {
    const last = out.at(-1);
    if (token.type === 'text' && last?.type === 'text' && last.end === token.start) {
      last.end = last.to = token.end;
      continue;
    }
    if (token.type === 'html' && token.tag?.startsWith('/')) {
      const open = out.map((entry) => entry.type === 'html' && entry.tag).lastIndexOf(token.tag.slice(1));
      if (open >= 0) {
        const children = out.splice(open + 1);
        const { start, end } = out.pop();
        out.push({ type: 'tag', tag: token.tag.slice(1), start, end: token.end, from: end, to: token.start, children });
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

/** Tokens of one block's inline text. `refs` resolves [text][name] links.
 * @returns {InlineToken[]} */
export function inlineTokens(source, { refs = null } = {}) {
  const wikis = source.includes('[[') ? new Map(parseWikilinks(source).map((link) => [link.start, link])) : null;
  let list = [];
  const brackets = [];
  let plain = 0; // where the text not yet in `list` starts
  let i = 0;
  const flush = (end) => {
    if (end > plain) list.push({ type: 'text', start: plain, end, from: plain, to: end });
  };
  const add = (type, end, extra = {}) => {
    flush(i);
    list.push({ type, start: i, end, from: i, to: end, ...extra });
    i = plain = end;
  };

  while (i < source.length) {
    const char = source[i];
    const wiki = wikis?.get(i);
    if (wiki) {
      add('wiki', wiki.end, { link: wiki });
      continue;
    }
    if (char === '\\') {
      if (source[i + 1] === '\n') add('br', i + 2);
      else if (PUNCT.test(source[i + 1] ?? '')) add('esc', i + 2, { from: i + 1 });
      else i += 1;
      continue;
    }
    if (char === '\n') {
      let start = i;
      while (start > plain && source[start - 1] === ' ') start -= 1;
      flush(start);
      list.push({ type: 'br', start, end: i + 1, from: i, to: i + 1 });
      i = plain = i + 1;
      continue;
    }
    if (char === '`') {
      const run = at(/`+/y, source, i)[0];
      let close = source.indexOf(run, i + run.length);
      while (close >= 0 && (source[close - 1] === '`' || source[close + run.length] === '`')) {
        while (source[close] === '`') close += 1;
        close = source.indexOf(run, close);
      }
      if (close < 0) i += run.length;
      else add('code', close + run.length, { from: i + run.length, to: close });
      continue;
    }
    if (char === '<') {
      const auto = at(AUTOLINK, source, i);
      if (auto) {
        const href = auto[1].includes(':') ? auto[1] : `mailto:${auto[1]}`;
        add('url', i + auto[0].length, { from: i + 1, to: i + auto[0].length - 1, href });
        continue;
      }
      const tag = at(TAG, source, i);
      if (tag) {
        const name = /^<(\/?[a-z\d]+)\s*>$/i.exec(tag[0])?.[1].toLowerCase();
        add('html', i + tag[0].length, name && TAGS.has(name.replace('/', '')) ? { tag: name } : {});
        continue;
      }
    }
    if (char === '&') {
      const entity = at(ENTITY, source, i);
      if (entity) {
        add('entity', i + entity[0].length);
        continue;
      }
    }
    if (char === '[' || (char === '!' && source[i + 1] === '[')) {
      const image = char === '!';
      add('text', i + (image ? 2 : 1), {});
      brackets.push({ index: list.length - 1, image, live: true });
      continue;
    }
    if (char === ']') {
      const open = brackets.pop();
      if (open?.live) {
        const before = list[open.index];
        let target = source[i + 1] === '(' ? destination(source, i + 2) : null;
        if (!target && refs) {
          const named = at(/\[((?:\\.|[^\\[\]])*)\]/y, source, i + 1);
          const key = named?.[1].trim() || source.slice(before.end, i);
          const ref = refs.get(key.trim().replace(/\s+/g, ' ').toLowerCase());
          if (ref) target = { ...ref, end: i + 1 + (named?.[0].length ?? 0) };
        }
        if (target) {
          flush(i);
          const inside = list.splice(open.index + 1);
          list.pop();
          list.push({
            type: open.image ? 'image' : 'link',
            start: before.start,
            end: target.end,
            from: before.end,
            to: i,
            href: target.href,
            title: target.title,
            children: tidy(pairRuns(inside)),
          });
          // A link cannot hold another link.
          if (!open.image) for (const bracket of brackets) if (!bracket.image) bracket.live = false;
          i = plain = target.end;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (char === '*' || char === '_' || char === '~' || char === '=') {
      let end = i;
      while (source[end] === char) end += 1;
      const size = end - i;
      const prev = i ? source[i - 1] : '';
      const next = source[end] ?? '';
      const left = !space(next) && (!punctuation(next) || space(prev) || punctuation(prev));
      const right = !space(prev) && (!punctuation(prev) || space(next) || punctuation(next));
      const word = char === '_';
      const usable = char === '=' ? size === 2 : char === '~' ? size < 3 : true;
      if (!usable || (!left && !right)) {
        i = end;
        continue;
      }
      add('run', end, {
        char,
        size,
        opens: left && (!word || !right || punctuation(prev)),
        closes: right && (!word || !left || punctuation(next)),
      });
      continue;
    }
    if (
      (char === 'h' || char === 'w' || char === 'f' || char === 'H' || char === 'W') &&
      !/[\w]/.test(source[i - 1] ?? '')
    ) {
      const match = at(URL, source, i);
      const url = match && trimUrl(match[0]);
      if (url && /[a-z\d]/i.test(url.replace(/^(?:https?:\/\/|ftp:\/\/|www\.)/i, ''))) {
        add('url', i + url.length, { href: /^www/i.test(url) ? `http://${url}` : url });
        continue;
      }
    }
    if (char === '@') {
      const name = MAIL.exec(source.slice(plain, i));
      const host = name && at(MAIL_HOST, source, i);
      if (host) {
        const start = i - name[0].length;
        const end = i + host[0].length;
        flush(start);
        list.push({ type: 'url', start, end, from: start, to: end, href: `mailto:${source.slice(start, end)}` });
        i = plain = end;
        continue;
      }
    }
    i += 1;
  }
  flush(i);
  list = tidy(pairRuns(list));
  return list;
}

/** Call `visit` for every token, parents first. */
export function walkTokens(tokens, visit) {
  for (const token of tokens) {
    visit(token);
    if (token.children) walkTokens(token.children, visit);
  }
}

/** What a reader sees of a token, where that differs from its source. */
export function shownText(token, source) {
  if (token.type === 'wiki') {
    const { target, display, fragment } = token.link;
    return display || `${target}${fragment ? `#${fragment}` : ''}`;
  }
  return token.type === 'br' || token.type === 'image' || token.type === 'html'
    ? ''
    : source.slice(token.from, token.to);
}

/** The source offset behind the n-th character a reader sees. */
export function sourceOffset(tokens, source, shown) {
  let left = shown;
  const find = (list) => {
    for (const token of list) {
      if (token.children && token.type !== 'image') {
        const found = find(token.children);
        if (found !== null) return found;
        continue;
      }
      const size = token.type === 'entity' ? 1 : shownText(token, source).length;
      if (left <= size && size) {
        if (token.type !== 'wiki') return Math.min(token.to, token.from + left);
        return left === size ? token.end : token.start;
      }
      left -= size;
    }
    return null;
  };
  return find(tokens) ?? source.length;
}
