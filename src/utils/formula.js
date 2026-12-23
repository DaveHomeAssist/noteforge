// The formula language for Collections: a small expression parser and evaluator.
// Nothing here can run code. There is no eval, no Function, no access to objects
// or their prototypes, no assignment and no loop. An expression can only read the
// row it belongs to, through `env.prop(name)`, and call the functions in FUNCTIONS.
// Contract and function list: docs/spec/collections.md.
//
//   prop("Unit price") * Quantity
//   if(Status == "Done", "Shipped", dateBetween(Due, today()) + " days left")
//   Name.lower().contains("mixer")
//
// A blank value stays blank through arithmetic, so an unknown never turns into 0.

import { addCalendarDays, addCalendarMonths, isCalendarDate, localDateKey } from './local-date.js';

const MAX_SOURCE = 4000;
const MAX_DEPTH = 60;
const MAX_TEXT = 20_000;

export class FormulaError extends Error {}
const fail = (message) => {
  throw new FormulaError(message);
};

// --- reading ---------------------------------------------------------------

const TOKEN =
  /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([\p{L}_][\p{L}\p{N}_]*)|(==|!=|<=|>=|&&|\|\||[-+*/%^<>!?:(),.[\]]))/uy;

function tokenize(source) {
  const text = String(source ?? '');
  if (text.length > MAX_SOURCE) fail('This formula is too long.');
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const from = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) {
      const rest = text.slice(from).trim();
      if (!rest) break;
      fail('Unexpected ' + rest[0] + '.');
    }
    const [all, number, string, word, op] = m;
    const end = from + all.length;
    if (number) tokens.push({ kind: 'number', value: Number(number), end });
    else if (string)
      tokens.push({
        kind: 'string',
        value: string.slice(1, -1).replace(/\\(.)/gs, (_, c) => (c === 'n' ? '\n' : c)),
        start: end - string.length,
        end,
      });
    else if (word) tokens.push({ kind: 'word', value: word, start: end - word.length, end });
    else tokens.push({ kind: 'op', value: op, end });
  }
  return tokens;
}

const WORD_OPS = { and: '&&', or: '||' };
const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%'], ['^']];
// Obsidian Bases writes note.x, note["x"] and formula.x for what is simply a property here.
const SCOPES = ['note', 'formula'];

/**
 * Parse a formula. Nodes: {t:'lit',v} {t:'prop',name} {t:'neg'|'not',a} {t:'bin',op,a,b} {t:'call',fn,args}.
 * @throws {FormulaError} with a message a person can act on.
 */
export function parseFormula(source) {
  const tokens = tokenize(source);
  if (!tokens.length) fail('Write a formula.');
  let i = 0;
  let depth = 0;
  const peek = (value) => tokens[i]?.kind === 'op' && tokens[i].value === value;
  const take = (value) => peek(value) && Boolean(++i);
  const need = (value) => take(value) || fail('Expected ' + value + '.');
  const binaryAt = (level) => {
    const token = tokens[i];
    const op = token?.kind === 'word' ? WORD_OPS[token.value] : token?.kind === 'op' ? token.value : null;
    return op && LEVELS[level].includes(op) ? op : null;
  };

  const list = (close) => {
    const args = [];
    if (take(close)) return args;
    do args.push(ternary());
    while (take(','));
    need(close);
    return args;
  };
  const call = (name, args) => {
    if (name === 'prop') {
      if (args.length !== 1 || args[0].t !== 'lit' || typeof args[0].v !== 'string')
        fail('prop() needs one property name in quotes.');
      return { t: 'prop', name: args[0].v };
    }
    if (!Object.hasOwn(FUNCTIONS, name)) fail('There is no function called ' + name + '.');
    const [min, max] = FUNCTIONS[name];
    if (args.length < min || args.length > max) fail(name + '() has the wrong number of values.');
    return { t: 'call', fn: name, args };
  };

  function ternary() {
    if (++depth > MAX_DEPTH) fail('This formula is nested too deeply.');
    let node = binary(0);
    if (take('?')) {
      const yes = ternary();
      need(':');
      node = { t: 'call', fn: 'if', args: [node, yes, ternary()] };
    }
    depth--;
    return node;
  }
  function binary(level) {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    for (let op = binaryAt(level); op; op = binaryAt(level)) {
      i++;
      // Powers group from the right: 2 ^ 3 ^ 2 is 2 ^ 9.
      left = { t: 'bin', op, a: left, b: binary(op === '^' ? level : level + 1) };
    }
    return left;
  }
  function unary() {
    if (++depth > MAX_DEPTH) fail('This formula is nested too deeply.');
    let node;
    if (take('-')) node = { t: 'neg', a: unary() };
    else if (take('!') || (tokens[i]?.kind === 'word' && tokens[i].value === 'not' && ++i))
      node = { t: 'not', a: unary() };
    else node = postfix(primary());
    depth--;
    return node;
  }
  function postfix(start) {
    let node = start;
    for (;;) {
      if (take('.')) {
        const name = tokens[i++];
        if (name?.kind !== 'word') fail('Expected a name after the dot.');
        if (take('(')) node = call(name.value, [node, ...list(')')]);
        else if (node.t === 'prop' && SCOPES.includes(node.name)) node = { t: 'prop', name: name.value };
        else if (node.t === 'prop' && node.name === 'file' && ['name', 'basename'].includes(name.value))
          node = { t: 'prop', name: 'Title' };
        else if (name.value === 'length') node = call('length', [node]);
        else fail('Cannot read .' + name.value + ' here.');
      } else if (take('[')) {
        const [index, extra] = list(']');
        if (!index || extra) fail('Expected one value in [ ].');
        node =
          node.t === 'prop' && SCOPES.includes(node.name) && index.t === 'lit' && typeof index.v === 'string'
            ? { t: 'prop', name: index.v }
            : call('at', [node, index]);
      } else return node;
    }
  }
  function primary() {
    const token = tokens[i++];
    if (!token) fail('The formula stops too early.');
    if (token.kind === 'number' || token.kind === 'string') return { t: 'lit', v: token.value };
    if (token.kind === 'word') {
      if (token.value === 'true' || token.value === 'false') return { t: 'lit', v: token.value === 'true' };
      if (token.value === 'null') return { t: 'lit', v: null };
      if (take('(')) return call(token.value, list(')'));
      return { t: 'prop', name: token.value };
    }
    if (token.value !== '(') fail('Unexpected ' + token.value + '.');
    const node = ternary();
    need(')');
    return node;
  }

  const tree = ternary();
  if (i < tokens.length) fail('Unexpected ' + tokens[i].value + '.');
  return tree;
}

/** Every property a formula reads. */
export function formulaProperties(node, found = new Set()) {
  if (node.t === 'prop') found.add(node.name);
  for (const child of [node.a, node.b, ...(node.args || [])]) if (child) formulaProperties(child, found);
  return found;
}

/** The same formula after a property is renamed. A formula that does not parse is returned as it is. */
export function renameInFormula(source, from, to) {
  let tokens;
  try {
    tokens = tokenize(source);
  } catch {
    return source;
  }
  let out = '';
  let last = 0;
  tokens.forEach((token, i) => {
    const before = tokens[i - 1]?.value;
    const quoted = token.kind === 'string' && (before === '(' ? tokens[i - 2]?.value === 'prop' : before === '[');
    const bare = token.kind === 'word' && before !== '.' && tokens[i + 1]?.value !== '(';
    const scoped = token.kind === 'word' && before === '.' && SCOPES.includes(tokens[i - 2]?.value);
    if (token.value !== from || !(quoted || bare || scoped)) return;
    const start = scoped ? tokens[i - 2].start : token.start;
    out += source.slice(last, start) + (quoted ? JSON.stringify(to) : 'prop(' + JSON.stringify(to) + ')');
    last = token.end;
  });
  return out + source.slice(last);
}

// --- values ----------------------------------------------------------------

const blank = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const truthy = (v) => !blank(v) && v !== false && v !== 0;
export const formulaText = (v) =>
  v == null
    ? ''
    : Array.isArray(v)
      ? v.map(formulaText).join(', ')
      : typeof v === 'object'
        ? JSON.stringify(v)
        : String(v);
const text = (v) => {
  const s = formulaText(v);
  return s.length > MAX_TEXT ? fail('The result is too long.') : s;
};
const kind = (v) =>
  Array.isArray(v) ? 'a list' : typeof v === 'string' ? 'text' : typeof v === 'boolean' ? 'a checkbox' : 'this';
const number = (v) => (typeof v === 'number' ? v : fail('Expected a number, found ' + kind(v) + '.'));
const day = (v) => {
  const s = String(v ?? '').slice(0, 10);
  return isCalendarDate(s) ? s : null;
};
const needDay = (v) => day(v) || fail('Expected a date, found ' + kind(v) + '.');
const finite = (n) => (Number.isFinite(n) ? n : null);
const items = (v) => (Array.isArray(v) ? v : blank(v) ? [] : [v]);
const numbers = (args) =>
  args
    .flatMap(items)
    .filter((v) => !blank(v))
    .map(number);
const epoch = (iso) => Date.parse(iso + 'T00:00:00Z') / 86_400_000;
const same = (a, b) => (blank(a) && blank(b)) || JSON.stringify(a) === JSON.stringify(b);

const DURATION = /^\s*(\d+)\s*(d|days?|w|weeks?|M|months?|y|years?)\s*$/;
function shift(iso, amount, unit = 'days') {
  const u = /^m(onths?)?$/i.test(unit) ? 'M' : String(unit)[0]?.toLowerCase();
  const n = Math.trunc(number(amount));
  if (Math.abs(n) > 100_000) fail('That date is too far away.');
  if (u === 'M' || u === 'y') return addCalendarMonths(iso, u === 'y' ? n * 12 : n);
  if (u === 'd' || u === 'w') return addCalendarDays(iso, u === 'w' ? n * 7 : n);
  return fail('Use days, weeks, months or years.');
}
function between(a, b, unit = 'days') {
  const days = epoch(needDay(a)) - epoch(needDay(b));
  const u = String(unit)[0]?.toLowerCase();
  if (u === 'd') return days;
  if (u === 'w') return Math.trunc(days / 7);
  if (u !== 'm' && u !== 'y') return fail('Use days, weeks, months or years.');
  const [y1, m1, d1] = day(a).split('-').map(Number);
  const [y2, m2, d2] = day(b).split('-').map(Number);
  let months = (y1 - y2) * 12 + m1 - m2;
  if (months > 0 && d1 < d2) months--;
  if (months < 0 && d1 > d2) months++;
  return Math.trunc(months / (u === 'y' ? 12 : 1));
}

/** Median, or null for an empty list. Shared with rollups. */
export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return !s.length ? null : s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export const sumOf = (values) => {
  const total = values.reduce((a, b) => a + b, 0);
  // Binary fractions: 0.1 + 0.2 is 0.3 to a person.
  return finite(Number(total.toPrecision(15)));
};
export const meanOf = (values) => (values.length ? sumOf(values) / values.length : null);
const part = (at) => (v) => (blank(v) ? null : Number(needDay(v).split('-')[at]));
// A function of one value that leaves a blank blank.
const each =
  (fn) =>
  (v, ...rest) =>
    blank(v) ? null : fn(v, ...rest);
const roundTo = (v, digits = 0) => {
  const f = 10 ** Math.max(0, Math.min(10, Math.trunc(number(digits))));
  return Math.round((number(v) + Number.EPSILON) * f) / f;
};
const order = (a, b) =>
  typeof a === 'number' && typeof b === 'number' ? a - b : text(a).localeCompare(text(b), undefined, { numeric: true });
const has = (v, want) => (Array.isArray(v) ? v.some((entry) => same(entry, want)) : text(v).includes(text(want)));

// name: [fewest values, most values, function]. `if` is evaluated lazily in run().
const FUNCTIONS = Object.assign(Object.create(null), {
  if: [2, 3, null],
  empty: [1, 1, blank],
  isEmpty: [1, 1, blank],
  isTruthy: [1, 1, truthy],
  length: [1, 1, (v) => (Array.isArray(v) ? v.length : [...text(v)].length)],
  contains: [2, 2, has],
  startsWith: [2, 2, (v, s) => text(v).startsWith(text(s))],
  endsWith: [2, 2, (v, s) => text(v).endsWith(text(s))],
  lower: [1, 1, each((v) => text(v).toLowerCase())],
  upper: [1, 1, each((v) => text(v).toUpperCase())],
  trim: [1, 1, each((v) => text(v).trim())],
  replace: [3, 3, each((v, a, b) => (blank(a) ? v : text(text(v).split(text(a)).join(text(b)))))],
  split: [2, 2, each((v, by) => text(v).split(text(by)))],
  slice: [
    2,
    3,
    each((v, from, to) => (Array.isArray(v) ? v : text(v)).slice(number(from), to == null ? undefined : number(to))),
  ],
  concat: [1, 50, (...args) => (args.some(Array.isArray) ? args.flatMap(items) : text(args.map(text).join('')))],
  join: [2, 2, (v, by) => text(items(v).map(text).join(text(by)))],
  text: [1, 1, text],
  toString: [1, 1, text],
  number: [
    1,
    1,
    each((v) => (typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? v : finite(Number(text(v))))),
  ],
  toNumber: [
    1,
    1,
    each((v) => (typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? v : finite(Number(text(v))))),
  ],
  round: [1, 2, each(roundTo)],
  toFixed: [2, 2, each((v, n) => roundTo(v, n).toFixed(Math.max(0, Math.min(10, Math.trunc(number(n))))))],
  floor: [1, 1, each((v) => Math.floor(number(v)))],
  ceil: [1, 1, each((v) => Math.ceil(number(v)))],
  abs: [1, 1, each((v) => Math.abs(number(v)))],
  sqrt: [1, 1, each((v) => finite(Math.sqrt(number(v))))],
  min: [1, 50, (...args) => (args.flatMap(items).filter((v) => !blank(v)).length ? Math.min(...numbers(args)) : null)],
  max: [1, 50, (...args) => (args.flatMap(items).filter((v) => !blank(v)).length ? Math.max(...numbers(args)) : null)],
  sum: [1, 50, (...args) => sumOf(numbers(args))],
  average: [1, 50, (...args) => meanOf(numbers(args))],
  median: [1, 50, (...args) => median(numbers(args))],
  first: [1, 1, (v) => items(v)[0] ?? null],
  last: [1, 1, (v) => items(v).at(-1) ?? null],
  at: [2, 2, (v, i) => items(v)[number(i)] ?? null],
  unique: [1, 1, (v) => items(v).filter((entry, i, all) => all.findIndex((other) => same(entry, other)) === i)],
  sort: [1, 1, (v) => [...items(v)].sort(order)],
  reverse: [1, 1, (v) => [...items(v)].reverse()],
  list: [1, 50, (...args) => args.flatMap(items)],
  date: [1, 1, each(needDay)],
  dateAdd: [2, 3, each((v, n, unit) => shift(needDay(v), n, unit))],
  dateSubtract: [2, 3, each((v, n, unit) => shift(needDay(v), -number(n), unit))],
  dateBetween: [2, 3, (a, b, unit) => (blank(a) || blank(b) ? null : between(a, b, unit))],
  year: [1, 1, part(0)],
  month: [1, 1, part(1)],
  day: [1, 1, part(2)],
  today: [0, 0, null],
  now: [0, 0, null],
});

export const FORMULA_FUNCTIONS = Object.keys(FUNCTIONS).sort();

function binary(op, a, b) {
  if (op === '==') return same(a, b);
  if (op === '!=') return !same(a, b);
  if ('<>'.includes(op[0])) {
    if (blank(a) || blank(b)) return false;
    if (typeof a !== typeof b || typeof a === 'object') fail('Cannot compare ' + kind(a) + ' with ' + kind(b) + '.');
    return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
  }
  const date = (op === '+' || op === '-') && typeof a === 'string' && day(a);
  if (date && typeof b === 'string') {
    const m = DURATION.exec(b);
    if (m) return shift(date, op === '-' ? -Number(m[1]) : Number(m[1]), m[2]);
    if (op === '-' && day(b)) return between(a, b);
  }
  if (op === '+' && (typeof a === 'string' || typeof b === 'string')) return text(text(a) + text(b));
  if (blank(a) || blank(b)) return null;
  const x = number(a);
  const y = number(b);
  if (op === '+') return sumOf([x, y]);
  if (op === '-') return sumOf([x, -y]);
  return finite(op === '*' ? Number((x * y).toPrecision(15)) : op === '/' ? x / y : op === '%' ? x % y : x ** y);
}

/**
 * Evaluate a parsed formula for one row.
 * @param {any} node
 * @param {{prop:(name:string)=>unknown, today?:()=>string}} env
 */
export function runFormula(node, env) {
  const run = (n) => {
    if (n.t === 'lit') return n.v;
    if (n.t === 'prop') return env.prop(n.name) ?? null;
    if (n.t === 'not') return !truthy(run(n.a));
    if (n.t === 'neg') {
      const v = run(n.a);
      return blank(v) ? null : -number(v);
    }
    if (n.t === 'bin') {
      if (n.op === '&&') return truthy(run(n.a)) && truthy(run(n.b));
      if (n.op === '||') return truthy(run(n.a)) || truthy(run(n.b));
      return binary(n.op, run(n.a), run(n.b));
    }
    if (n.fn === 'if') return truthy(run(n.args[0])) ? run(n.args[1]) : n.args[2] ? run(n.args[2]) : null;
    if (n.fn === 'today' || n.fn === 'now') return env.today?.() ?? localDateKey();
    return FUNCTIONS[n.fn][2](...n.args.map(run));
  };
  return run(node);
}

export const isTruthy = truthy;

// --- Obsidian Bases ----------------------------------------------------------

const BASES_GLOBAL = ['if', 'min', 'max', 'today', 'now', 'number', 'date', 'list'];
const BASES_METHOD = Object.assign(Object.create(null), {
  empty: 'isEmpty',
  text: 'toString',
  toNumber: 'number',
  ...Object.fromEntries(
    'isEmpty isTruthy contains startsWith endsWith lower trim replace split slice join toString round toFixed floor ceil abs unique sort reverse'
      .split(' ')
      .map((name) => [name, name]),
  ),
});

/** The same formula in Obsidian Bases syntax. Throws when Bases has no equivalent. */
export function toBasesFormula(node, ref) {
  const out = (n) => {
    if (n.t === 'lit') return JSON.stringify(n.v);
    if (n.t === 'prop') return ref(n.name);
    if (n.t === 'not') return '!(' + out(n.a) + ')';
    if (n.t === 'neg') return '-(' + out(n.a) + ')';
    if (n.t === 'bin') {
      if (n.op === '^') fail('Obsidian Bases has no power operator.');
      const side = (c) => (c.t === 'bin' ? '(' + out(c) + ')' : out(c));
      return side(n.a) + ' ' + n.op + ' ' + side(n.b);
    }
    const [first, ...rest] = n.args;
    if (n.fn === 'toNumber') return 'number(' + out(first) + ')';
    if (BASES_GLOBAL.includes(n.fn)) return n.fn + '(' + n.args.map(out).join(', ') + ')';
    if (n.fn === 'length') return (first.t === 'bin' ? '(' + out(first) + ')' : out(first)) + '.length';
    if (!BASES_METHOD[n.fn]) fail('Obsidian Bases has no ' + n.fn + '() function.');
    const on = first.t === 'bin' || first.t === 'neg' || first.t === 'not' ? '(' + out(first) + ')' : out(first);
    return on + '.' + BASES_METHOD[n.fn] + '(' + rest.map(out).join(', ') + ')';
  };
  return out(node);
}
