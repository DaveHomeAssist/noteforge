// The chart block: a fenced `nf-chart` block drawn from a collection view, as inline SVG.
// The fence holds only settings, so it reads as text anywhere else and always shows
// today's rows here. Contract: docs/spec/collections.md.
import {
  NO_VALUE,
  VIEW_KEY,
  applyView,
  cellValue,
  collectionMembers,
  columnFor,
  groupRows,
  hasMarker,
  linkLabel,
  listCollections,
  readCollection,
  readView,
} from '../utils/collections.js';
import { meanOf, sumOf } from '../utils/formula.js';
import { gbtn, h, opt, options } from './dom.js';

export const CHART_LANG = 'nf-chart';
const KEYS = ['view', 'type', 'group', 'measure', 'property'];
const MEASURES = { count: 'Number of rows', sum: 'Sum of', average: 'Average of' };
const MAX_GROUPS = 40;

/** `key: value` lines. Lines this version does not know are kept. */
export function parseChart(source) {
  const spec = { other: [] };
  for (const line of String(source ?? '').split('\n')) {
    const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (m && KEYS.includes(m[1])) spec[m[1]] = m[2];
    else if (line.trim()) spec.other.push(line);
  }
  return spec;
}
export const writeChart = (spec) =>
  [...KEYS.filter((k) => spec[k]).map((k) => k + ': ' + spec[k]), ...(spec.other || [])].join('\n');

/** The rows behind a chart, grouped and measured. */
export async function chartData(db, engine, spec) {
  const title = linkLabel(spec.view || '');
  const note = title ? db.resolveTitle(title) : null;
  if (!note) return { problem: title ? 'There is no view called ' + title + '.' : 'Choose a view to chart.' };
  const isView = hasMarker(note.content, VIEW_KEY);
  const collection = await readCollection(isView ? db.getNote(note.parentId) : note);
  if (!collection) return { problem: note.title + ' is not a collection or one of its views.' };
  const view = isView ? await readView(note) : { filters: [], sorts: [], groupBy: null };
  const { rows } = await collectionMembers(db, collection.id, engine);
  const names = collection.schema.map((c) => c.name);
  const group =
    [
      spec.group,
      view.groupBy,
      collection.schema.find((c) => ['status', 'select'].includes(c.type))?.name,
      names[0],
    ].find((n) => names.includes(n)) ?? null;
  if (!group) return { collection, problem: 'Add a property to ' + collection.title + ' to group by.' };
  const measure = Object.hasOwn(MEASURES, spec.measure ?? '') ? spec.measure : 'count';
  const property = names.includes(spec.property) ? spec.property : null;
  const shown = applyView(rows, view, collection);
  const all = groupRows(shown, group, collection)
    .filter((g) => g.rows.length || g.value !== NO_VALUE)
    .map((g) => {
      const numbers = g.rows.map((row) => cellValue(row, property)).filter((v) => typeof v === 'number');
      const value = measure === 'count' ? g.rows.length : measure === 'sum' ? sumOf(numbers) : meanOf(numbers);
      return { label: g.label, value };
    });
  return {
    collection,
    note,
    group,
    measure,
    property,
    rows: shown.length,
    points: all.slice(0, MAX_GROUPS),
    left: Math.max(0, all.length - MAX_GROUPS),
    problem: measure !== 'count' && !property ? 'Choose a property to add up.' : null,
  };
}

const SVG = 'http://www.w3.org/2000/svg';
function s(tag, props, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props || {})) if (v != null) el.setAttribute(k, String(v));
  el.append(...children.flat().filter((c) => c != null));
  return el;
}
const number = (v) => (v == null ? 'no value' : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
const fit = (label, px) => {
  const room = Math.max(3, Math.floor(px / 7));
  return label.length > room ? label.slice(0, room - 1) + '…' : label;
};
/** Round numbers for an axis from `low` to `high`. */
function ticks(low, high, count = 4) {
  const span = high - low || 1;
  const unit = 10 ** Math.floor(Math.log10(span / count));
  const step = unit * [1, 2, 5, 10].find((f) => unit * f * count >= span);
  const out = [];
  for (let v = Math.floor(low / step) * step; v < high + step; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

function bars(points, width) {
  const row = 30;
  const left = Math.min(180, Math.max(70, width * 0.32));
  const right = 64;
  const values = points.map((p) => p.value ?? 0);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const x = (v) => left + ((v - low) / (high - low || 1)) * (width - left - right);
  return s(
    'svg',
    { width, height: points.length * row + 8, 'aria-hidden': 'true' },
    s('line', { class: 'nf-chart__axis', x1: x(0), x2: x(0), y1: 0, y2: points.length * row + 4 }),
    points.map((p, i) => {
      const y = i * row + 4;
      const v = p.value ?? 0;
      const w = Math.abs(x(v) - x(0));
      const r = Math.min(4, w);
      const to = v < 0 ? -1 : 1;
      // Square where the bar meets the axis, rounded where the value is.
      const path = `M${x(0)} ${y + 3}h${to * (w - r)}q${to * r} 0 ${to * r} ${r}v${18 - 2 * r}q0 ${r} ${-to * r} ${r}h${-to * (w - r)}z`;
      return s(
        'g',
        { class: 'nf-chart__mark' },
        s('title', {}, p.label + ': ' + number(p.value)),
        s('rect', { class: 'nf-chart__hit', x: 0, y, width, height: row - 2 }),
        s('text', { x: left - 8, y: y + 17, 'text-anchor': 'end' }, fit(p.label, left - 12)),
        w > 0 ? s('path', { class: 'nf-chart__bar', d: path }) : null,
        s(
          'text',
          { class: 'nf-chart__value', x: (v < 0 ? x(0) : x(v)) + 6, y: y + 17 },
          p.value == null ? 'none' : number(p.value),
        ),
      );
    }),
  );
}

function line(points, width) {
  const height = 220;
  const values = points.map((p) => p.value).filter((v) => v != null);
  const scale = ticks(Math.min(0, ...values), Math.max(1, ...values));
  const [low, high] = [scale[0], scale.at(-1)];
  const box = { left: 48, right: 20, top: 12, bottom: 28 };
  const x = (i) => box.left + (points.length > 1 ? i / (points.length - 1) : 0.5) * (width - box.left - box.right);
  const y = (v) => height - box.bottom - ((v - low) / (high - low)) * (height - box.top - box.bottom);
  // A blank breaks the line; it is never drawn as zero.
  let d = '';
  points.forEach((p, i) => {
    if (p.value != null)
      d += (i && points[i - 1].value != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.value).toFixed(1);
  });
  const every = Math.ceil(points.length / Math.max(2, Math.floor((width - box.left) / 90)));
  const step = (width - box.left - box.right) / Math.max(1, points.length - 1);
  return s(
    'svg',
    { width, height, 'aria-hidden': 'true' },
    scale
      .map((v) => [
        s('line', { class: 'nf-chart__grid', x1: box.left, x2: width - box.right, y1: y(v), y2: y(v) }),
        s('text', { x: box.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, number(v)),
      ])
      .flat(),
    s('path', { class: 'nf-chart__line', d }),
    points.map((p, i) =>
      s(
        'g',
        { class: 'nf-chart__mark' },
        s('title', {}, p.label + ': ' + number(p.value)),
        s('rect', {
          class: 'nf-chart__hit',
          x: x(i) - Math.min(step / 2, 40),
          y: 0,
          width: Math.min(step, 80) || 40,
          height: height - box.bottom,
        }),
        p.value == null ? null : s('circle', { class: 'nf-chart__dot', cx: x(i), cy: y(p.value), r: 4 }),
        i % every
          ? null
          : s(
              'text',
              { x: x(i), y: height - 8, 'text-anchor': i ? (i === points.length - 1 ? 'end' : 'middle') : 'start' },
              fit(p.label, 84),
            ),
      ),
    ),
  );
}

/**
 * Draw a chart into `host` and keep it current. `save(text)` stores new settings;
 * without it the chart is read only.
 */
export function mountChart(host, { db, engine, source, save = null, openView = null, showSource = null }) {
  const plot = h('div', { class: 'nf-chart__plot' });
  const head = h('div', { class: 'nf-chart__head' });
  const foot = h('div', { class: 'nf-chart__foot' });
  host.append(head, plot, foot);
  const spec = parseChart(source);
  let data = null;
  let width = 0;
  let tableOpen = false;

  const draw = () => {
    if (!data) return;
    width = Math.max(240, Math.floor(plot.clientWidth) || 560);
    if (data.problem || !data.points.length) {
      plot.replaceChildren(h('p', { class: 'muted' }, data.problem || 'No rows in this view yet.'));
      foot.replaceChildren();
      return;
    }
    const what = MEASURES[data.measure] + (data.measure === 'count' ? '' : ' ' + data.property) + ' by ' + data.group;
    plot.replaceChildren(
      h(
        'div',
        {
          class: 'nf-chart__svg',
          role: 'img',
          'aria-label': what + '. ' + data.points.map((p) => p.label + ' ' + number(p.value)).join(', ') + '.',
        },
        (spec.type === 'line' ? line : bars)(data.points, width),
      ),
    );
    foot.replaceChildren(
      h(
        'span',
        { class: 'muted' },
        what +
          ' · ' +
          data.rows +
          (data.rows === 1 ? ' row' : ' rows') +
          (data.left ? ' · ' + data.left + ' more groups not shown' : ''),
      ),
      h(
        'details',
        { open: tableOpen, ontoggle: (e) => (tableOpen = e.target.open) },
        h('summary', {}, 'Show as a table'),
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h('tr', {}, h('th', { scope: 'col' }, data.group), h('th', { scope: 'col' }, MEASURES[data.measure])),
          ),
          h(
            'tbody',
            {},
            data.points.map((p) => h('tr', {}, h('th', { scope: 'row' }, p.label), h('td', {}, number(p.value)))),
          ),
        ),
      ),
    );
  };

  const settings = async () => {
    const title = data.note?.title ?? h('span', {}, 'Chart');
    if (!save) return head.replaceChildren(h('strong', {}, title));
    const set = (key) => (e) => {
      spec[key] = e.target.value;
      if (key === 'view') for (const k of ['group', 'property']) delete spec[k];
      save(writeChart(spec));
    };
    const choices = [];
    for (const c of await listCollections(db)) {
      choices.push([c.title, c.title + ': all rows']);
      for (const v of (await collectionMembers(db, c.id)).views) choices.push([v.title, c.title + ': ' + v.title]);
    }
    const columns = data.collection?.schema ?? [];
    const now = data.note?.title ?? '';
    const select = (label, key, items) =>
      h(
        'label',
        {},
        h('span', { class: 'sr-only' }, label),
        h('select', { 'aria-label': label, 'data-chart': key, onchange: set(key) }, items),
      );
    const controls = [
      select('Chart view', 'view', [
        h('option', { value: '' }, 'Choose a view'),
        choices.map(([v, label]) => opt('[[' + v + ']]', label, '[[' + now + ']]')),
      ]),
      data.collection &&
        select('Chart type', 'type', [opt('bar', 'Bars', spec.type || 'bar'), opt('line', 'Line', spec.type)]),
      data.collection &&
        select(
          'Group by',
          'group',
          columns.map((c) => opt(c.name, 'By ' + c.name, data.group)),
        ),
      data.collection &&
        select(
          'Measure',
          'measure',
          Object.entries(MEASURES).map(([v, label]) => opt(v, label, data.measure)),
        ),
      data.collection &&
        data.measure !== 'count' &&
        select('Property to measure', 'property', [
          h('option', { value: '' }, 'Choose a property'),
          options(
            columns
              .filter((c) => ['number', 'formula', 'rollup'].includes(columnFor(data.collection, c.name).type))
              .map((c) => c.name),
            data.property ?? '',
          ),
        ]),
      data.note &&
        openView &&
        gbtn('Open', () => openView(data.collection.id, data.note.id === data.collection.id ? null : data.note.id)),
      showSource && gbtn('Edit source', showSource),
    ];
    head.replaceChildren(...controls.filter(Boolean));
  };

  let token = 0;
  const refresh = async (full) => {
    const mine = ++token;
    const next = await chartData(db, engine, spec);
    if (mine !== token) return;
    data = next;
    if (full) await settings();
    draw();
  };
  const resize = new ResizeObserver(() => {
    if (Math.abs(plot.clientWidth - width) > 1 && plot.clientWidth) draw();
  });
  resize.observe(plot);
  const stop = db.subscribe(() => {
    // A redrawn editor drops the old block, and its chart stops listening.
    if (!host.isConnected) return dispose();
    void refresh(!head.contains(document.activeElement));
  });
  function dispose() {
    stop();
    resize.disconnect();
  }
  void refresh(true);
  return { dispose, refresh };
}
