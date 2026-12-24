// YAML for note properties and .base files: a reader for YAML 1.2 (core schema) and
// a writer. The reader knows where each top-level entry stands, so changing one
// property is an edit to its own lines and every other byte stays as it was.
//
// Left out on purpose, and reported as errors: custom tags, `? ` keys and more than
// one document. test/yaml.test.mjs compares both halves with the `yaml` package,
// which is a development dependency only.

export class YamlError extends Error {
  constructor(code, message, pos = 0) {
    super(message);
    this.code = code;
    this.pos = pos;
  }
}

const ESCAPES = {
  0: '\0',
  a: '\x07',
  b: '\b',
  t: '\t',
  '\t': '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
  e: '\x1b',
  ' ': ' ',
  '"': '"',
  '/': '/',
  '\\': '\\',
  N: '\x85',
  _: '\xa0',
  L: '\u2028',
  P: '\u2029',
};
const HEX = { x: 2, u: 4, U: 8 };
const NULL = /^(?:~|null|Null|NULL)?$/;
const BOOL = /^(?:true|True|TRUE|false|False|FALSE)$/;
const INT = /^[-+]?\d+$/;
const FLOAT = /^[-+]?(?:\.\d+|\d+(?:\.\d*)?)(?:[eE][-+]?\d+)?$/;
const SPECIAL = /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/** What a plain scalar means in the core schema. */
export function plainValue(text) {
  if (NULL.test(text)) return null;
  if (BOOL.test(text)) return /^t/i.test(text);
  if (/^0o[0-7]+$/.test(text)) return Number.parseInt(text.slice(2), 8);
  if (INT.test(text) || /^0x[\da-fA-F]+$/.test(text) || FLOAT.test(text)) return Number(text);
  if (SPECIAL.test(text)) return /nan/i.test(text) ? Number.NaN : text[0] === '-' ? -Infinity : Infinity;
  return text;
}

class Reader {
  constructor(source, { maxAliasCount = 100 } = {}) {
    this.s = source;
    this.p = 0;
    this.anchors = new Map();
    this.maxAliasCount = maxAliasCount;
    this.depth = 0;
  }

  fail(code, message, pos = this.p) {
    throw new YamlError(code, message, pos);
  }

  column(pos = this.p) {
    return pos - (this.s.lastIndexOf('\n', pos - 1) + 1);
  }

  /** Past spaces, comments and line ends to the next thing. Says whether a line ended. */
  skip() {
    const { s } = this;
    let line = this.p === 0;
    for (;;) {
      const from = this.p;
      while (s[this.p] === ' ' || s[this.p] === '\t') this.p += 1;
      if (s[this.p] === '#' && (this.p === 0 || /\s/.test(s[this.p - 1])))
        while (this.p < s.length && s[this.p] !== '\n') this.p += 1;
      if (s[this.p] === '\n') {
        this.p += 1;
        line = true;
      } else {
        if (line && this.p < s.length && s.slice(from, this.p).includes('\t') && !this.flow)
          this.fail('TAB_AS_INDENT', 'Tabs are not allowed as indentation');
        return line;
      }
    }
  }

  /** `- `, `: ` and `? ` need a space or a line end behind them. */
  mark(char, pos = this.p) {
    return this.s[pos] === char && /^[\s]?$/.test(this.s[pos + 1] ?? '');
  }

  document() {
    let start = this.p;
    if (/^---(?=\s|$)/.test(this.s)) this.p = 3;
    this.skip();
    if (this.s[this.p] === '%') this.fail('UNSUPPORTED', 'YAML directives are not supported');
    start = this.p;
    const empty =
      this.p >= this.s.length || (!this.column() && /^\.\.\.(?=\s|$)/.test(this.s.slice(this.p, this.p + 4)));
    const node = !empty ? this.node(-1) : { value: null, start, end: start };
    this.skip();
    if (/^\.\.\.(?=\s|$)/.test(this.s.slice(this.p)) && !this.column()) {
      this.p += 3;
      this.skip();
    }
    if (this.p < this.s.length)
      this.fail(
        /^---(?=\s|$)/.test(this.s.slice(this.p)) ? 'MULTIPLE_DOCS' : 'UNEXPECTED_TOKEN',
        'Unexpected text after the end of the values',
      );
    return node;
  }

  /** A value that starts here. `parent` is the column of the block that holds it. */
  node(parent, { inline = false } = {}) {
    if (++this.depth > 200) this.fail('TOO_DEEP', 'The values are nested too deeply');
    const { s } = this;
    const start = this.p;
    let anchor = null;
    let own = !inline; // a new line, or right behind `- `: a block may start here
    if (s[this.p] === '&') {
      anchor = this.name();
      const line = this.skip();
      if (line) own = true;
      else if (own) own = null; // an anchor on a key belongs to the key
      if (line && this.column() <= parent && !(this.mark('-') && this.column() === parent)) {
        const node = { value: null, start, end: this.p, kind: 'plain' };
        this.anchors.set(anchor, node);
        this.depth -= 1;
        return node;
      }
    }
    if (s[this.p] === '!') this.fail('TAG_RESOLVE_FAILED', 'Tags are not supported');
    const char = s[this.p];
    let node;
    if (own !== false && this.mark('-')) {
      if (own === null) this.fail('BAD_ANCHOR', 'An anchor needs a line of its own before a list');
      node = this.sequence(this.column());
    } else if (this.mark('-')) this.fail('BLOCK_AS_IMPLICIT_KEY', 'A list cannot start on this line');
    else if (this.mark('?') && own) node = this.mapping(this.column());
    else if (this.mark('?')) this.fail('NON_STRING_KEY', 'A `? ` key needs a line of its own');
    else if (char === '|' || char === '>') node = this.block(parent);
    else {
      const at = this.p;
      const first = this.leaf(parent);
      const oneLine = !s.slice(at, this.p).includes('\n');
      const behind = this.p;
      while (s[this.p] === ' ' || s[this.p] === '\t') this.p += 1;
      if (this.mark(':') && first.kind !== 'done') {
        if (own === false || !oneLine)
          this.fail('BLOCK_AS_IMPLICIT_KEY', 'Nested mappings are not allowed in compact mappings');
        this.p = at;
        if (own === null) {
          this.p = start;
          node = this.mapping(this.column());
          anchor = null;
        } else node = this.mapping(this.column());
      } else {
        this.p = behind;
        node = first;
      }
    }
    node = { ...node, start };
    if (anchor) this.anchors.set(anchor, node);
    this.depth -= 1;
    return node;
  }

  name() {
    this.p += 1;
    const from = this.p;
    while (this.p < this.s.length && !/[\s,[\]{}]/.test(this.s[this.p])) this.p += 1;
    if (this.p === from) this.fail('BAD_ALIAS', 'An anchor or alias needs a name');
    return this.s.slice(from, this.p);
  }

  /** A scalar, an alias or a flow collection. */
  leaf(parent) {
    const char = this.s[this.p];
    if (char === '"' || char === "'") return this.quoted(parent);
    if (char === '[' || char === '{') return this.flowOf(parent);
    if (char === '*') return this.alias();
    return this.plain(parent);
  }

  alias() {
    const start = this.p;
    const name = this.name();
    const known = this.anchors.get(name);
    if (!known) this.fail('BAD_ALIAS', `Unresolved alias: ${name}`, start);
    known.uses = (known.uses ?? 0) + 1;
    known.weight ??= weigh(known);
    if (known.uses * known.weight > this.maxAliasCount) this.fail('TOO_MANY_ALIASES', 'Too many aliases', start);
    return { value: known.value, kind: 'alias', of: known, start, end: this.p };
  }

  /** A plain scalar, over several lines where the lines are indented enough. */
  plain(parent) {
    const { s } = this;
    const start = this.p;
    if (/[,[\]{}#&*!|>'"%@`]/.test(s[start] ?? '') && !(s[start] === '#' && start))
      this.fail('BAD_SCALAR_START', `Plain value cannot start with ${s[start]}`);
    if (this.flow && this.mark('-')) this.fail('BLOCK_IN_FLOW', 'A list cannot start inside brackets');
    let text = '';
    let end = start;
    let breaks = 0;
    for (;;) {
      const from = this.p;
      while (this.p < s.length && s[this.p] !== '\n') {
        const char = s[this.p];
        if (char === ':' && (/^\s?$/.test(s[this.p + 1] ?? '') || (this.flow && /[,[\]{}]/.test(s[this.p + 1])))) break;
        if (char === '#' && this.p > start && /\s/.test(s[this.p - 1])) break;
        if (this.flow && /[,[\]{}]/.test(char)) break;
        this.p += 1;
      }
      const line = s.slice(from, this.p).replace(/[ \t]+$/, '');
      if (line) {
        text += (breaks === 0 ? '' : breaks === 1 ? ' ' : '\n'.repeat(breaks - 1)) + line;
        end = from + line.length;
        breaks = 0;
      }
      if (s[this.p] !== '\n') break;
      // The next line goes on with this value when it is indented further than the block.
      let next = this.p;
      let lines = 0;
      while (s[next] === '\n') {
        lines += 1;
        next += 1;
        while (s[next] === ' ' || s[next] === '\t') next += 1;
      }
      if (next >= s.length || s[next] === '#' || this.column(next) <= parent) break;
      if (!this.flow && this.column(next) === 0 && /^(?:---|\.\.\.)(?:\s|$)/.test(s.slice(next))) break;
      if (this.flow && /[,[\]{}]/.test(s[next])) break;
      if (this.flow && s[next] === ':' && /^[\s,[\]{}]?$/.test(s[next + 1] ?? '')) break;
      this.p = next;
      breaks = lines;
    }
    this.p = end;
    return { value: plainValue(text), text, kind: 'plain', start, end };
  }

  quoted(parent) {
    const { s } = this;
    const start = this.p;
    const quote = s[this.p++];
    let text = '';
    let hold = 0; // text up to here is kept when a line ends
    for (;;) {
      const char = s[this.p];
      if (char === undefined) this.fail('MISSING_CHAR', `Missing closing ${quote}quote`, start);
      if (char === quote) {
        if (quote === "'" && s[this.p + 1] === "'") {
          text += "'";
          this.p += 2;
          hold = text.length;
          continue;
        }
        this.p += 1;
        break;
      }
      if (char === '\n' || (char === '\\' && quote === '"' && s[this.p + 1] === '\n')) {
        const joined = char === '\\';
        if (joined) this.p += 1;
        else text = text.slice(0, hold) + text.slice(hold).replace(/[ \t]+$/, '');
        let lines = 0;
        while (s[this.p] === '\n') {
          lines += 1;
          this.p += 1;
          while (s[this.p] === ' ' || s[this.p] === '\t') this.p += 1;
        }
        if (this.p < s.length && this.column() <= parent)
          this.fail('BAD_INDENT', 'A value over several lines must be indented');
        text += lines === 1 ? (joined ? '' : ' ') : '\n'.repeat(lines - 1);
        hold = text.length;
        continue;
      }
      if (char === '\\' && quote === '"') {
        const code = s[this.p + 1];
        const size = HEX[code];
        if (size) {
          const digits = s.slice(this.p + 2, this.p + 2 + size);
          const point = /^[\da-fA-F]+$/.test(digits) && digits.length === size ? Number.parseInt(digits, 16) : -1;
          if (point < 0 || point > 0x10ffff) this.fail('BAD_DQ_ESCAPE', 'Invalid escape sequence');
          text += String.fromCodePoint(point);
          this.p += 2 + size;
        } else {
          if (!(code in ESCAPES)) this.fail('BAD_DQ_ESCAPE', `Invalid escape sequence \\${code}`);
          text += ESCAPES[code];
          this.p += 2;
        }
        hold = text.length;
        continue;
      }
      text += char;
      this.p += 1;
    }
    return { value: text, text, kind: quote, start, end: this.p };
  }

  /** `|` and `>` blocks. */
  block(parent) {
    const { s } = this;
    const start = this.p;
    const head = /^[|>]([-+]?[1-9]?|[1-9][-+])(?:[ \t]+#[^\n]*|[ \t]*)(?=\n|$)/.exec(s.slice(this.p, this.p + 400));
    if (!head) this.fail('UNEXPECTED_TOKEN', 'Block scalar header is not valid');
    const folded = s[this.p] === '>';
    const keep = /[-+]/.exec(head[1])?.[0] ?? '';
    const digit = Number(/\d/.exec(head[1])?.[0] ?? 0);
    this.p += head[0].length;
    const rest = s.slice(this.p + 1).split('\n');
    const base = Math.max(parent, 0) + (parent < 0 ? 0 : 0);
    let indent = digit ? base + digit : 0;
    if (!digit) {
      let widest = 0;
      for (const line of rest) {
        const lead = /^ */.exec(line)[0].length;
        if (lead === line.length) {
          widest = Math.max(widest, lead);
          continue;
        }
        indent = lead > parent ? lead : 0;
        if (indent && widest > indent)
          this.fail('BAD_INDENT', 'Block scalars with more-indented leading empty lines must use an indicator');
        break;
      }
      indent ||= Math.max(widest, parent + 1);
    }
    const lines = [];
    let used = 0;
    let end = this.p;
    for (const [index, line] of rest.entries()) {
      const lead = /^ */.exec(line)[0].length;
      if (lead < indent && lead < line.length) break;
      if (index === rest.length - 1 && !line.length) break; // the end of the source is not a line
      lines.push(line.slice(indent));
      used += line.length + 1;
      if (lead < line.length) end = this.p + used;
    }
    if (this.p < s.length) this.p = Math.min(s.length, this.p + used);
    let last = lines.length;
    while (last && !lines[last - 1]) last -= 1;
    const trailing = lines.length - last;
    let text = '';
    if (!folded) text = lines.slice(0, last).join('\n');
    else {
      let gap = 0;
      let before = null;
      for (const line of lines.slice(0, last)) {
        if (!line) {
          gap += 1;
          continue;
        }
        const deep = /^[ \t]/.test(line);
        if (before === null) text += '\n'.repeat(gap);
        else if (deep || before) text += '\n'.repeat(gap + 1);
        else text += gap ? '\n'.repeat(gap) : ' ';
        text += line;
        before = deep;
        gap = 0;
      }
    }
    if (keep === '+') text += '\n'.repeat(trailing + (last ? 1 : 0));
    else if (!keep && last) text += '\n';
    return { value: text, text, kind: folded ? '>' : '|', start, end: Math.max(end, start + head[0].length) };
  }

  sequence(column) {
    const start = this.p;
    const value = [];
    const items = [];
    let end = this.p;
    while (this.p < this.s.length && this.column() === column && this.mark('-')) {
      this.p += 1;
      const line = this.skip();
      let item;
      if (this.p >= this.s.length || (line && this.column() <= column)) item = { value: null, kind: 'plain', end };
      else item = this.node(column);
      value.push(item.value);
      items.push(item);
      end = Math.max(end, item.end ?? end);
      this.next(column);
    }
    return { value, items, kind: 'seq', start, end };
  }

  /** On to the next entry of a block, which must be on a line of its own. */
  next(column) {
    this.skip();
    const line = !this.s.slice(this.p - this.column(), this.p).trim();
    if (this.p >= this.s.length) return;
    if (!line) this.fail('UNEXPECTED_TOKEN', 'Unexpected text after a value');
    if (this.column() > column) this.fail('BAD_INDENT', 'All entries of a block must start at the same column');
  }

  mapping(column) {
    const { s } = this;
    const start = this.p;
    const value = new Map();
    const entries = [];
    let end = this.p;
    while (this.p < s.length && this.column() === column) {
      if (!column && /^(?:---|\.\.\.)(?:\s|$)/.test(s.slice(this.p, this.p + 4))) break;
      const from = this.p;
      let anchor = null;
      if (s[this.p] === '&') {
        anchor = this.name();
        while (s[this.p] === ' ') this.p += 1;
      }
      if (s[this.p] === '!') this.fail('TAG_RESOLVE_FAILED', 'Tags are not supported');
      if (this.mark('-')) this.fail('UNEXPECTED_TOKEN', 'A list item cannot stand between properties');
      const marked = this.mark('?');
      if (marked) {
        this.p += 1;
        while (s[this.p] === ' ') this.p += 1;
        if (!/[^\s#&!|>-]/.test(s[this.p] ?? '')) this.fail('NON_STRING_KEY', 'Complex keys are not supported');
      }
      const key = this.mark(':') ? { text: '', start: this.p, end: this.p, kind: 'plain' } : this.leaf(column);
      if (key.kind === 'flow') this.fail('NON_STRING_KEY', 'With stringKeys, all keys must be strings', from);
      const name = key.kind === 'alias' ? String(key.of.text ?? key.value) : key.text;
      if (key.kind === 'alias' && key.of.text === undefined)
        this.fail('NON_STRING_KEY', 'With stringKeys, all keys must be strings', from);
      while (s[this.p] === ' ' || s[this.p] === '\t') this.p += 1;
      if (marked) {
        const behind = this.p;
        if (this.mark(':')) this.fail('NON_STRING_KEY', 'Complex keys are not supported');
        this.skip();
        if (this.p >= s.length || this.column() !== column || !this.mark(':')) {
          if (value.has(name)) this.fail('DUPLICATE_KEY', 'Map keys must be unique', from);
          value.set(name, null);
          entries.push({
            name,
            key,
            item: { value: null, text: '', kind: 'bare', start: key.end, end: key.end },
            start: from,
            end: key.end,
          });
          end = key.end;
          this.p = behind;
          this.next(column);
          continue;
        }
      } else if (!this.mark(':') || s.slice(key.start, key.end).includes('\n'))
        this.fail('MISSING_CHAR', 'Implicit keys need to be on a single line, with a colon after them', from);
      if (anchor) this.anchors.set(anchor, { value: name, text: name });
      if (value.has(name)) this.fail('DUPLICATE_KEY', 'Map keys must be unique', from);
      this.p += 1;
      const colon = this.p;
      const line = this.skip();
      let item;
      const at = this.column();
      if (this.p >= s.length || (line && (at < column || (at === column && !this.mark('-')))))
        item = { value: null, text: '', kind: 'plain', start: colon, end: colon };
      else item = this.node(column, { inline: !line });
      value.set(name, item.value);
      entries.push({ name, key, item, start: from, end: Math.max(item.end, colon) });
      end = entries.at(-1).end;
      this.next(column);
    }
    return { value, entries, kind: 'map', column, start, end };
  }

  /** `[a, b]` and `{a: b}`. */
  flowOf(parent) {
    const { s } = this;
    const start = this.p;
    const list = s[this.p++] === '[';
    const close = list ? ']' : '}';
    const outer = this.flow;
    this.flow = true;
    if (++this.depth > 200) this.fail('TOO_DEEP', 'The values are nested too deeply');
    /** @type {any} */
    const value = list ? [] : new Map();
    const items = [];
    const step = () => {
      const line = this.skip();
      if (this.p >= s.length) this.fail('MISSING_CHAR', `Missing closing ${close}`, start);
      if (line && this.column() <= parent)
        this.fail('BAD_INDENT', 'A list or map in brackets must be sufficiently indented');
    };
    step();
    while (s[this.p] !== close) {
      if (s[this.p] === ',') this.fail('UNEXPECTED_TOKEN', 'Unexpected , in brackets');
      let anchor = null;
      if (s[this.p] === '&') {
        anchor = this.name();
        step();
      }
      if (s[this.p] === '!') this.fail('TAG_RESOLVE_FAILED', 'Tags are not supported');
      if (this.mark('?')) this.fail('NON_STRING_KEY', 'Complex keys are not supported');
      const from = this.p;
      const empty = s[this.p] === ':' && /^[\s,[\]{}]?$/.test(s[this.p + 1] ?? '');
      const bare = /[,\]}]/.test(s[this.p]);
      const node = empty || bare ? { value: null, text: '', kind: 'plain', end: this.p } : this.leaf(parent);
      if (anchor) this.anchors.set(anchor, node);
      const lineBefore = s.slice(from, this.p).includes('\n');
      const after = this.p;
      step();
      // JSON-like keys may have the colon right behind them.
      const json = node.kind === '"' || node.kind === "'" || node.kind === 'flow';
      const colon = s[this.p] === ':' && (json || /^[\s,[\]{}]?$/.test(s[this.p + 1] ?? ''));
      if (colon || !list) {
        if (node.kind === 'flow' || (node.kind === 'alias' && node.of.text === undefined))
          this.fail('NON_STRING_KEY', 'With stringKeys, all keys must be strings', from);
        if (colon && list && (lineBefore || s.slice(after, this.p).includes('\n')))
          this.fail('MULTILINE_IMPLICIT_KEY', 'Implicit keys of flow sequence pairs need to be on a single line', from);
        const name = node.kind === 'alias' ? String(node.of.text) : node.text;
        let held = { value: null };
        if (colon) {
          this.p += 1;
          step();
          let inner = null;
          if (s[this.p] === '&') {
            inner = this.name();
            step();
          }
          if (s[this.p] === '!') this.fail('TAG_RESOLVE_FAILED', 'Tags are not supported');
          if (!/[,\]}]/.test(s[this.p])) held = this.leaf(parent);
          if (inner) this.anchors.set(inner, held);
          step();
        }
        if (list) {
          value.push(new Map([[name, held.value]]));
          items.push({ entries: [{ item: held }] });
        } else {
          if (value.has(name)) this.fail('DUPLICATE_KEY', 'Map keys must be unique', from);
          value.set(name, held.value);
          items.push(held);
        }
      } else {
        value.push(node.value);
        items.push(node);
      }
      if (s[this.p] === ',') {
        this.p += 1;
        step();
      } else if (s[this.p] !== close) this.fail('MISSING_CHAR', `Missing , or ${close}`);
    }
    this.p += 1;
    this.flow = outer;
    this.depth -= 1;
    return { value, items, kind: 'flow', map: !list, start, end: this.p };
  }
}

/** How often resolving a value would copy another aliased value. */
function weigh(node) {
  if (node.kind === 'alias') return (node.of.uses ?? 0) * (node.of.weight ?? 1);
  const inside = node.items ?? node.entries?.map((entry) => entry.item) ?? [];
  return inside.length
    ? Math.max(0, ...inside.map((item) => (item.entries ? weigh(item) : weigh(item))))
    : node.items || node.entries
      ? 0
      : 1;
}

/** Read YAML. Throws a YamlError with the position of the first problem.
 * @param {string} source with `\n` line ends
 * @param {{maxAliasCount?:number}} [options] */
export const readYaml = (source, options) => new Reader(source, options).document();

/** Maps as objects. A key like `__proto__` becomes an ordinary property. */
export function plainObject(value) {
  if (Array.isArray(value)) return value.map(plainObject);
  if (!(value instanceof Map)) return value;
  const out = {};
  for (const [key, held] of value)
    Object.defineProperty(out, key, { value: plainObject(held), enumerable: true, writable: true, configurable: true });
  return out;
}

/** The line and column, from 1, of a position. */
export function placeOf(source, pos) {
  const before = source.slice(0, pos);
  return { line: before.split('\n').length, column: pos - before.lastIndexOf('\n') };
}

// === writing ================================================================

const UNSAFE = /^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :-]$/;

const inDouble = (text) =>
  JSON.stringify(text).replace(/[\x7f-\x9f\u2028\u2029\ufeff]/g, (char) => {
    const code = char.charCodeAt(0);
    return code < 256 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`;
  });
const inSingle = (text) => `'${text.replace(/'/g, "''")}'`;

/** One scalar as it stands behind `key: `. `style` is the quote the author used. */
function scalar(value, { style = '', indent = '', key = false } = {}) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number')
    return Number.isNaN(value)
      ? '.nan'
      : Number.isFinite(value)
        ? Object.is(value, -0)
          ? '-0'
          : String(value)
        : value < 0
          ? '-.inf'
          : '.inf';
  if (typeof value !== 'string') return String(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: YAML allows control characters only as escapes
  if (/[\0-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff\ud800-\udfff]/u.test(value)) return inDouble(value);
  if (value.includes('\n')) {
    // Several line ends at the close would mix with the blank lines around the property.
    if (key || style === '"' || /\n[\t ]*\n?$/.test(value.slice(0, -1)) || /\n[\t ]+$/.test(value) || !value.trim())
      return inDouble(value);
    const chomp = value.endsWith('\n') ? '' : '-';
    const body = chomp ? value : value.slice(0, -1);
    const deep = /^\n*[ \t]/.test(body) ? '2' : '';
    return `|${deep}${chomp}\n${body
      .split('\n')
      .map((line) => (line ? indent + line : ''))
      .join('\n')}`;
  }
  if (style === '"') return inDouble(value);
  if (style === "'") return inSingle(value);
  if (!UNSAFE.test(value) && typeof plainValue(value) === 'string' && value) return value;
  return value.includes('"') && !value.includes("'") ? inSingle(value) : inDouble(value);
}

const pairs = (value) =>
  (value instanceof Map ? [...value] : Object.entries(value)).filter(([, held]) => held !== undefined);

/** A value as lines. A collection starts on a line of its own. */
function lines(value, indent, style) {
  if (value === null || typeof value !== 'object') return ` ${scalar(value, { style, indent })}`;
  if (Array.isArray(value)) {
    if (!value.length) return ' []';
    return value.map((item) => `\n${indent}-${compact(item, `${indent}  `)}`).join('');
  }
  const entries = pairs(value);
  if (!entries.length) return ' {}';
  return entries.map((entry) => `\n${indent}${pair(entry, indent)}`).join('');
}
const pair = ([key, held], indent, style) =>
  `${scalar(String(key), { key: true })}:${lines(held, `${indent}  `, style)}`;
/** The first entry of a list item stands on the line of its dash. */
const compact = (item, indent) => lines(item, indent).replace(/^\n +/, ' ');

/** A value as a YAML document. */
export const writeYaml = (value) =>
  value !== null && typeof value === 'object' && (Array.isArray(value) ? value.length : pairs(value).length)
    ? `${lines(value, '').slice(1)}\n`
    : `${lines(value, '').trim()}\n`;

/** `source` with one top-level property set, renamed or, for `undefined`, removed.
 * @param {string} source @param {string} name @param {any} value @param {{rename?:string}} [options] */
export function editYaml(source, name, value, { rename } = {}) {
  const text = source && !source.endsWith('\n') ? `${source}\n` : source;
  const root = readYaml(text);
  if (root.kind !== 'map') {
    const map = new Map(root.value);
    if (rename !== undefined)
      return writeYaml(new Map([...map].map(([key, held]) => [key === name ? rename : key, held])));
    if (value === undefined) map.delete(name);
    else map.set(name, value);
    const comments = root.value === null && text.trim() ? text : '';
    return comments + writeYaml(map);
  }
  const { entries, column } = root;
  const indent = ' '.repeat(column);
  const entry = entries.find((other) => other.name === name);
  if (rename !== undefined) {
    const { key } = entry;
    const style = key.kind === '"' || key.kind === "'" ? key.kind : '';
    return text.slice(0, key.start) + scalar(rename, { key: true, style }) + text.slice(key.end);
  }
  if (!entry)
    return value === undefined ? text : `${text.replace(/\n*$/, '\n')}${indent}${pair([name, value], indent)}\n`;
  const { item } = entry;
  const lineEnd = (pos) => {
    const at = text.indexOf('\n', pos);
    return at < 0 ? text.length : at + 1;
  };
  const block = item.kind === '|' || item.kind === '>';
  const after = block ? item.end : lineEnd(Math.max(entry.start, item.end - (text[item.end - 1] === '\n' ? 1 : 0)));
  if (value === undefined) {
    const rest = text.slice(0, entry.start - column) + text.slice(after);
    return entries.length > 1 ? rest : `${rest}{}\n`;
  }
  const single = (kind) => kind === 'plain' || kind === '"' || kind === "'";
  const isScalar = value === null || typeof value !== 'object';
  const multiline = typeof value === 'string' && value.includes('\n');
  if (single(item.kind) && isScalar && !multiline) {
    const style = typeof value === 'string' && item.kind !== 'plain' ? item.kind : '';
    const from = item.start === item.end && item.text === '' ? item.start : item.start;
    const space = from === item.end && text[from - 1] === ':' ? ' ' : '';
    return text.slice(0, from) + space + scalar(value, { style }) + text.slice(item.end);
  }
  // Another shape: the property is written anew behind its own key.
  const head = text.slice(entry.start, text.indexOf(':', entry.key.end) + 1);
  return `${text.slice(0, entry.start)}${head}${lines(value, `${indent}  `)}\n${text.slice(after)}`;
}
