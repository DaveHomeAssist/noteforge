// NoteForge Flavored Markdown -> HTML text. The caller sanitizes the result; this
// file only has to be right, not safe. Inline rules come from inline.js, so what is
// shown, what is edited and what is exported agree. Rules: docs/spec/nfm.md section 20.

import { escapeHtml } from './helpers.js';
import { inlineTokens, shownText } from './inline.js';
import { columnsAt } from './block-nest.js';

const encode = (href) => {
  try {
    return encodeURI(href).replace(/%25/g, '%');
  } catch {
    return null;
  }
};
const attribute = (name, value) => (value ? ` ${name}="${escapeHtml(value)}"` : '');
const plain = (tokens, source) =>
  tokens.map((token) => (token.children ? plain(token.children, source) : shownText(token, source))).join('');

const BOOKMARK = /^\[((?:\\.|[^\\\]])*)\]\((https?:\/\/[^\s()]+) "bookmark"\)(?:\n([\s\S]*))?$/;
const FORMULA = /^\$\$([\s\S]+?)\$\$$/;

/** A paragraph that is more than text: a formula or a bookmark. Null for every other.
 * `math` draws a formula once its code is loaded. */
export function wholeHtml(text, { math = null } = {}) {
  const formula = math && FORMULA.exec(text);
  if (formula) return math(formula[1].trim());
  const bookmark = BOOKMARK.exec(text);
  if (!bookmark) return null;
  const [, title, href, about = ''] = bookmark;
  const host = href.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/.*$/, '');
  return `<a class="bookmark" href="${escapeHtml(encode(href) ?? '')}"><strong>${escapeHtml(plain(inlineTokens(title), title) || host)}</strong>${
    about && `<span>${escapeHtml(plain(inlineTokens(about), about))}</span>`
  }<small>${escapeHtml(host)}</small></a>`;
}

/** Inline tokens -> HTML. `wiki` draws a wikilink or embed. */
export function inlineHtml(tokens, source, options = {}) {
  return tokens
    .map((token) => {
      const inside = () => inlineHtml(token.children, source, options);
      const text = source.slice(token.from, token.to);
      switch (token.type) {
        case 'strong':
        case 'em':
        case 'del':
        case 'mark':
          return `<${token.type}>${inside()}</${token.type}>`;
        case 'tag':
          return `<${token.tag}>${inside()}</${token.tag}>`;
        case 'code': {
          const code = text.replace(/\n/g, ' ');
          return `<code>${escapeHtml(/^ .*\S.* $/s.test(code) ? code.slice(1, -1) : code)}</code>`;
        }
        case 'wiki':
          return options.wiki?.(token.link) ?? escapeHtml(shownText(token, source));
        case 'url':
        case 'link': {
          const label = token.children ? inside() : escapeHtml(text);
          const href = encode(token.href);
          return href === null ? label : `<a href="${escapeHtml(href)}"${attribute('title', token.title)}>${label}</a>`;
        }
        case 'image': {
          const src = encode(token.href);
          const alt = plain(token.children, source);
          if (src === null) return escapeHtml(alt);
          return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${attribute('title', token.title)}>`;
        }
        case 'br':
          return '<br>';
        case 'html':
        case 'entity':
          return text;
        default:
          return escapeHtml(text);
      }
    })
    .join('');
}

const HTML_BLOCK =
  /^ {0,3}<(?:\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)|\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>\s*$)/i;
const HTML_RAW = /^ {0,3}<(?:(script|pre|style|textarea)(?:\s|>|$)|(!--)|(\?)|(!\[CDATA\[)|(![a-z]))/i;
const HTML_RAW_END = [/<\/(?:script|pre|style|textarea)>/i, /-->/, /\?>/, /\]\]>/, />/];
const FENCE = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const RULE = /^ {0,3}(?:(?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const ITEM = /^( {0,3})([-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const QUOTE = /^ {0,3}> ?/;
const DEFINITION =
  /^ {0,3}\[((?:\\.|[^\\[\]])+)\]:\s*(?:<([^<>\n]*)>|(\S+))(?:\s+(?:"((?:\\.|[^\\"])*)"|'((?:\\.|[^\\'])*)'|\(((?:\\.|[^\\()])*)\)))?\s*$/;
const DIVIDER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const blank = (line) => !line.trim();
const width = (line) => /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length;
const dedent = (line, size) => {
  let i = 0;
  let col = 0;
  while (i < line.length && col < size && (line[i] === ' ' || line[i] === '\t'))
    col += line[i++] === '\t' ? 4 - (col % 4) : 1;
  return ' '.repeat(Math.max(0, col - size)) + line.slice(i);
};

function cells(line) {
  const row = line.trim().replace(/^\|/, '');
  const out = [''];
  for (let i = 0; i < row.length; i += 1) {
    if (row[i] === '\\' && row[i + 1] === '|') {
      out[out.length - 1] += '|';
      i += 1;
    } else if (row[i] === '|') out.push('');
    else out[out.length - 1] += row[i];
  }
  if (out.length > 1 && !out.at(-1).trim()) out.pop();
  return out.map((cell) => cell.trim());
}

/** A line that ends a paragraph without a blank line before it. */
const interrupts = (line) =>
  FENCE.test(line) ||
  RULE.test(line) ||
  HEADING.test(line) ||
  QUOTE.test(line) ||
  (HTML_BLOCK.test(line) && !/^ {0,3}<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>\s*$/i.test(line)) ||
  /^ {0,3}<\/?(?:details|summary|div|p|table|ul|ol|li|section|aside|h[1-6])\b/i.test(line) ||
  HTML_RAW.test(line) ||
  /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/.test(line);

function tableAt(lines, i) {
  if (!lines[i].includes('|') || !DIVIDER_ROW.test(lines[i + 1] ?? '')) return null;
  const head = cells(lines[i]);
  const rule = cells(lines[i + 1]);
  if (head.length !== rule.length) return null;
  const align = rule.map((cell) =>
    /^:.*:$/.test(cell) ? 'center' : cell.endsWith(':') ? 'right' : cell[0] === ':' ? 'left' : '',
  );
  const rows = [];
  let end = i + 2;
  while (end < lines.length && !blank(lines[end]) && !(interrupts(lines[end]) && !lines[end].trim().startsWith('|')))
    rows.push(cells(lines[end++]));
  return { head, align, rows, end };
}

function render(lines, context, { tight = false } = {}) {
  const inline = (text) => inlineHtml(inlineTokens(text, { refs: context.refs }), text, context);
  let out = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) {
      i += 1;
      continue;
    }
    if (width(line) >= 4) {
      const code = [];
      while (i < lines.length && (blank(lines[i]) || width(lines[i]) >= 4)) code.push(dedent(lines[i++], 4));
      while (blank(code.at(-1))) code.pop();
      out += `<pre><code>${escapeHtml(code.join('\n'))}\n</code></pre>\n`;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[2][0]}{${fence[2].length},}\\s*$`);
      const code = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i])) code.push(dedent(lines[i++], fence[1].length));
      i += 1;
      const language = fence[3].trim().split(/\s/)[0];
      const text = code.join('\n');
      if (language === 'math' && context.math) {
        out += `${context.math(text)}\n`;
        continue;
      }
      out += `<pre><code${attribute('class', language && `language-${language}`)}>${escapeHtml(text)}${text ? '\n' : ''}</code></pre>\n`;
      continue;
    }
    const columns = columnsAt(lines, i);
    if (columns) {
      const inside = columns.parts.map((part) => `<div>\n${render(part, context)}</div>\n`).join('');
      out += `<div class="columns">\n${inside}</div>\n`;
      i = columns.end;
      continue;
    }
    if (RULE.test(line)) {
      out += '<hr>\n';
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out += `<h${heading[1].length}>${inline((heading[2] ?? '').trim())}</h${heading[1].length}>\n`;
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const inside = [];
      // A paragraph in a quote may go on without its marker.
      while (
        i < lines.length &&
        (QUOTE.test(lines[i]) ||
          (!blank(lines[i]) && !blank(inside.at(-1)) && !ITEM.test(lines[i]) && !interrupts(lines[i])))
      )
        inside.push(lines[i++].replace(QUOTE, ''));
      out += `<blockquote>\n${render(inside, context)}</blockquote>\n`;
      continue;
    }
    if (ITEM.test(line)) {
      const [html, end] = renderList(lines, i, context);
      out += html;
      i = end;
      continue;
    }
    const raw = HTML_RAW.exec(line);
    if (raw || HTML_BLOCK.test(line)) {
      const html = [];
      if (raw) {
        const stop = HTML_RAW_END[raw.slice(1).findIndex(Boolean)];
        do html.push(lines[i]);
        while (!stop.test(lines[i++]) && i < lines.length);
      } else while (i < lines.length && !blank(lines[i])) html.push(lines[i++]);
      out += html.join('\n') + (i < lines.length ? '\n' : '');
      continue;
    }
    const table = tableAt(lines, i);
    if (table) {
      const row = (values, tag) =>
        `<tr>\n${table.head.map((_, c) => `<${tag}${attribute('align', table.align[c])}>${inline(values[c] ?? '')}</${tag}>\n`).join('')}</tr>\n`;
      out += `<table>\n<thead>\n${row(table.head, 'th')}</thead>\n`;
      if (table.rows.length) out += `<tbody>${table.rows.map((values) => row(values, 'td')).join('')}</tbody>`;
      out += '</table>\n';
      i = table.end;
      continue;
    }
    if (DEFINITION.test(line)) {
      i += 1;
      continue;
    }
    const text = [line.replace(/^ {0,3}/, '')];
    let level = 0;
    for (i += 1; i < lines.length && !blank(lines[i]); i += 1) {
      const under = /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[i]);
      if (under) {
        level = under[1][0] === '=' ? 1 : 2;
        i += 1;
        break;
      }
      if (interrupts(lines[i]) || tableAt(lines, i)) break;
      text.push(lines[i].replace(/^[ \t]+/, ''));
    }
    const whole = !level && wholeHtml(text.join('\n').trimEnd(), context);
    if (whole) {
      out += `${whole}\n`;
      continue;
    }
    const html = inline(text.join('\n').trimEnd());
    out += level ? `<h${level}>${html}</h${level}>\n` : tight ? html : `<p>${html}</p>\n`;
  }
  return out;
}

function renderList(lines, start, context) {
  const kind = (marker) => (/\d/.test(marker) ? marker.at(-1) : marker);
  const first = ITEM.exec(lines[start])[2];
  const items = [];
  let loose = false;
  let i = start;
  while (i < lines.length) {
    const match = ITEM.exec(lines[i]);
    if (!match || kind(match[2]) !== kind(first) || (items.length && RULE.test(lines[i]))) break;
    const after = lines[i].slice(match[0].length);
    const pad = blank(after) || width(after) > 4 ? 1 : width(after);
    const indent = match[1].length + match[2].length + pad;
    const body = [dedent(after, pad)];
    let fence = null;
    let gap = false;
    for (i += 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (blank(line)) {
        if (body.length === 1 && blank(body[0])) break;
        gap = true;
        body.push('');
        continue;
      }
      if (width(line) >= indent) {
        const inner = dedent(line, indent);
        // A blank line loosens this list only between its own item's blocks, not inside a list or fence there.
        const before = body.filter((entry) => !blank(entry) && !/^\s/.test(entry)).at(-1) ?? '';
        if (gap && !fence && !(ITEM.test(before) && (/^\s/.test(inner) || ITEM.test(inner)))) loose = true;
        const mark = FENCE.exec(inner);
        if (mark) fence = fence ? null : mark[2];
        gap = false;
        body.push(inner);
        continue;
      }
      // An editor's two-space nesting under "1." still nests.
      if (ITEM.test(line) && width(line) >= 2 && width(line) > match[1].length + 1) {
        gap = false;
        body.push(line.trimStart());
        for (; i + 1 < lines.length && !blank(lines[i + 1]) && width(lines[i + 1]) >= 2; i += 1)
          body.push(dedent(lines[i + 1], width(line)));
        continue;
      }
      if (ITEM.test(line) || gap || interrupts(line)) break;
      body.push(line.trimStart());
    }
    while (body.length > 1 && blank(body.at(-1))) body.pop();
    items.push(body);
    if (gap && i < lines.length && ITEM.test(lines[i]) && kind(ITEM.exec(lines[i])[2]) === kind(first)) loose = true;
  }
  const ordered = /\d/.test(first);
  const number = Number.parseInt(first, 10);
  const html = items
    .map((body) => {
      const task = /^\[([ xX])\][ \t]+(?=\S)/.exec(body[0]);
      if (task) body[0] = body[0].slice(task[0].length);
      const box = task ? `<input ${task[1] === ' ' ? '' : 'checked="" '}disabled="" type="checkbox"> ` : '';
      let inner = render(body, context, { tight: !loose });
      if (box) inner = loose && inner.startsWith('<p>') ? `<p>${box}${inner.slice(3)}` : box + inner;
      return `<li>${inner}</li>\n`;
    })
    .join('');
  const tag = ordered ? 'ol' : 'ul';
  return [`<${tag}${ordered && number !== 1 ? ` start="${number}"` : ''}>\n${html}</${tag}>\n`, i];
}

/** Markdown body (no frontmatter) -> unsanitized HTML. */
export function markdownHtml(source, options = {}) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const refs = new Map();
  if (source.includes(']:'))
    for (const line of lines) {
      const match = DEFINITION.exec(line);
      const key = match?.[1].trim().replace(/\s+/g, ' ').toLowerCase();
      if (match && !refs.has(key))
        refs.set(key, { href: match[2] ?? match[3], title: match[4] ?? match[5] ?? match[6] ?? null });
    }
  return render(lines, { ...options, refs: refs.size ? refs : null });
}
