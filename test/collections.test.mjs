import assert from 'node:assert/strict';
import test from 'node:test';
import { Database } from '../src/core/database.js';
import { parseFrontmatter } from '../src/utils/frontmatter.js';
import {
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  TITLE_COLUMN,
  VIEW_TYPES,
  VIRTUAL_THRESHOLD,
  applyView,
  calendarMonth,
  dateColumns,
  collectionMembers,
  columnFor,
  createCollection,
  createRow,
  createView,
  groupRows,
  hasMarker,
  listCollections,
  locateNote,
  moveRowToGroup,
  readCollection,
  readRow,
  readView,
  readWidths,
  reorderColumns,
  shiftColumn,
  setRowCell,
  parseIsoDay,
  starterViews,
  timelineLayout,
  updateView,
  virtualWindow,
  visibleColumns,
} from '../src/utils/collections.js';
import {
  csvRecords,
  importNotionDatabase,
  inferSchema,
  notionLinksToWikilinks,
  parseCsv,
  parseNotionDate,
  parseNotionRange,
  splitNotionPage,
} from '../src/utils/notion-import.js';

function backend(initial = {}) {
  const values = new Map(Object.entries(structuredClone(initial)));
  return {
    values,
    async load(key, fallback) {
      return values.has(key) ? structuredClone(values.get(key)) : fallback;
    },
    async save(key, value) {
      values.set(key, structuredClone(value));
      return true;
    },
    async saveMany(entries) {
      entries.forEach(([key, value]) => values.set(key, structuredClone(value)));
      return true;
    },
    async getStatus() {
      return { backend: 'indexeddb', available: true };
    },
  };
}

const openDb = () => new Database({ storageBackend: backend() }).init();
const fm = async (note) => (await parseFrontmatter(note.content)).properties;

// --- fixtures ------------------------------------------------------------

const GROKBOTS_SCHEMA = [
  {
    name: 'Lifecycle',
    type: 'select',
    options: ['Active', 'Paused', 'Retired'],
  },
  {
    name: 'Profile Status',
    type: 'select',
    options: ['Current', 'Needs review', 'Update needed'],
  },
  { name: 'Owner', type: 'text' },
  { name: 'Lane', type: 'multi-select', options: ['FMP', 'NoteForge', 'AV'] },
  { name: 'Last Reviewed', type: 'date' },
  { name: 'Pinned', type: 'boolean' },
];
const GROKBOTS_ROWS = [
  ['Ground Lift', 'Active', 'Current', 'Dave', ['NoteForge']],
  ['Genlock', 'Active', 'Needs review', 'Dave', ['FMP']],
  ['Scaler (3D)', 'Active', 'Update needed', 'Dave', ['FMP', 'AV']],
  ['Matrix SBD', 'Paused', 'Needs review', 'Dave', []],
  ['Ops Hub Bot', 'Retired', 'Current', 'Dave', []],
];

async function grokbotsFixture(db) {
  const parent = await createCollection(db, {
    title: 'DB | Grokbots',
    schema: GROKBOTS_SCHEMA,
  });
  for (const [title, lifecycle, profile, owner, lane] of GROKBOTS_ROWS)
    await createRow(db, parent.id, {
      title,
      fields: {
        Lifecycle: lifecycle,
        'Profile Status': profile,
        Owner: owner,
        ...(lane.length ? { Lane: lane } : {}),
      },
    });
  const views = {};
  for (const view of starterViews(GROKBOTS_SCHEMA, 'DB | Grokbots'))
    views[view.title] = await createView(db, parent.id, view);
  return { parent, views };
}

// Shape of Dave's DB | Projects & Software, read-only from Notion on 2026-12-20:
// 72 properties = 1 title + 14 text + 9 select + 1 status + 4 multi-select + 5 date
// + 3 url + 1 number + 4 checkbox + 13 relation + 8 rollup + 4 formula
// + 1 person + 2 place + 1 created_time + 1 last_edited_time.
function projectsSchema() {
  const schema = [];
  const add = (names, type, extra = {}) => names.forEach((name) => schema.push({ name, type, options: [], ...extra }));
  add(
    [
      'Banner (deprecated)',
      'Blocker',
      'Canonical Key',
      'Data Stores',
      'Local Path',
      'Milestone',
      'Next Action',
      'Next Step',
      'Notes',
      'Output Contract',
      'Project Description',
      'System Primitive',
      'Use Case',
      'rename',
    ],
    'text',
  );
  schema.push(
    {
      name: 'Category 1',
      type: 'select',
      options: ['Event', 'Travel', 'Financial', 'Family', 'Other', 'Home Improvement'],
    },
    {
      name: 'Focus',
      type: 'select',
      options: ['Current', 'This Week', 'None'],
    },
    { name: 'Health', type: 'select', options: ['Green', 'Yellow', 'Red'] },
    {
      name: 'Priority',
      type: 'select',
      options: ['Low', 'Medium', 'High', 'Urgent'],
    },
    {
      name: 'Record Role',
      type: 'select',
      options: ['Project', 'Program', 'Workstream', 'Feature', 'Hub', 'Resource', 'Reference', 'Infrastructure'],
    },
    {
      name: 'Software Class',
      type: 'select',
      options: ['Web App', 'Website', 'Game', 'AI / Agent', 'Dev Tool', 'Dashboard'],
    },
    {
      name: 'Top Level Category',
      type: 'select',
      options: ['Inbox', 'Capture', 'Build', 'Execution', 'System', 'Databases'],
    },
    {
      name: 'Type',
      type: 'select',
      options: ['Project', 'Spec', 'Build', 'Prototype', 'Feature', 'Bug Fix'],
    },
    {
      name: 'Type Code',
      type: 'select',
      options: ['PRJ', 'SFT', 'DOC', 'OPS'],
    },
    {
      name: 'Status',
      type: 'status',
      options: [],
      groups: [
        { name: 'to_do', options: ['TMP', 'Planned', 'On Hold'] },
        {
          name: 'in_progress',
          options: ['Doing', 'Ongoing', 'Waiting', 'Blocked'],
        },
        { name: 'complete', options: ['Done', 'Archived', 'Cancelled'] },
      ],
    },
  );
  add(['Agent Surface', 'Category', 'Department', 'Family Members'], 'multi-select');
  add(['Completed Date', 'Date', 'Due Date', 'Last Update', 'Start Date'], 'date');
  add(['Canonical Source', 'Hub Page', 'Primary link'], 'url');
  add(['Budget'], 'number');
  add(['AV', 'Archived', 'Software Project', 'Surface'], 'boolean');
  add(['Owner'], 'text', { notion_type: 'person' });
  add(['Place', '📍 Location'], 'text', { notion_type: 'place' });
  add(['Created'], 'date', { notion_type: 'created_time', read_only: true });
  add(['Edited'], 'date', { notion_type: 'last_edited_time', read_only: true });
  for (const name of [
    'Audits',
    'Captures',
    'Dev Logs',
    'Dev Project Registry',
    'Notes & Logs',
    'Parent item',
    'Research',
    'Review Contract',
    'Session Reports',
    'Status Check Runs',
    'Sub-item',
    'Tasks',
    'Workstation Rows',
  ])
    schema.push({
      name,
      type: 'relation',
      options: [],
      target: 'collection://' + name.toLowerCase().replace(/\W+/g, '-'),
    });
  const rollups = [
    ['Dev Log Count', 'Dev Logs', 'count'],
    ['Latest Dev Log', 'Dev Logs', 'latest_date'],
    ['Repo Source Commit', 'Dev Project Registry', 'show_original'],
    ['Repo Verification', 'Dev Project Registry', 'show_unique'],
    ['WS Gate', 'Workstation Rows', 'show_unique'],
    ['WS Light', 'Workstation Rows', 'show_unique'],
    ['WS Needs Dave', 'Workstation Rows', 'checked'],
    ['WS Next Action', 'Workstation Rows', 'show_original'],
  ];
  for (const [name, relation, aggregation] of rollups)
    schema.push({
      name,
      type: 'rollup',
      options: [],
      rollup: { relation, property: '', aggregation },
    });
  for (const name of ['Latest Activity', 'Localization Key', 'Meta', 'Progress'])
    schema.push({
      name,
      type: 'formula',
      options: [],
      formula: 'notion:' + name,
    });
  return schema;
}

async function projectsFixture(db) {
  const schema = projectsSchema();
  const parent = await createCollection(db, {
    title: 'DB | Projects & Software',
    schema,
  });
  const rows = [
    [
      'PRJ | NoteForge',
      {
        Status: 'Doing',
        Priority: 'High',
        Health: 'Green',
        Focus: 'Current',
        Archived: false,
        'Software Project': true,
        Tasks: ['[[Task A]]', '[[Task B]]'],
        'Dev Log Count': 12,
        Progress: '40%',
        notion_id: 'a'.repeat(32),
      },
    ],
    [
      'PRJ | FMP Suite',
      {
        Status: 'Blocked',
        Priority: 'Urgent',
        Health: 'Red',
        Archived: false,
        Tasks: ['[[Task C]]'],
        'Dev Log Count': 3,
      },
    ],
    ['PRJ | Old Thing', { Status: 'Done', Priority: 'Low', Archived: true }],
    [
      'PRJ | MixMash',
      {
        Status: 'Ongoing',
        Priority: 'Medium',
        Health: 'Yellow',
        Archived: false,
      },
    ],
    ['PRJ | Someday', { Priority: 'Low', Archived: false }],
  ];
  for (const [title, fields] of rows) await createRow(db, parent.id, { title, fields });
  const view = (v) => createView(db, parent.id, v);
  const views = {
    active: await view({
      title: 'Active Projects',
      type: 'table',
      filters: [{ property: 'Archived', op: 'equals', values: ['false'] }],
      sorts: [{ property: 'Priority', direction: 'desc' }],
      columns: ['Status', 'Priority', 'Health', 'Next Step'],
    }),
    board: await view({ title: 'Board', type: 'board', groupBy: 'Status' }),
    blocked: await view({
      title: 'BLOCKED AND WAITING',
      type: 'table',
      filters: [
        { property: 'Archived', op: 'not_equals', values: ['true'] },
        { property: 'Status', op: 'equals', values: ['Blocked', 'Waiting'] },
      ],
      columns: ['Status', 'Blocker', 'Owner'],
    }),
    missingRole: await view({
      title: 'Missing Record Role',
      type: 'table',
      filters: [{ property: 'Record Role', op: 'empty', values: [] }],
    }),
  };
  return { parent, views, schema };
}

const titles = (rows) => rows.map((r) => r.title);

// --- collections ---------------------------------------------------------

test('collection parent stores schema (incl. relation/rollup/formula slots) and rows are child notes with frontmatter', async () => {
  const db = await openDb();
  const { parent, schema } = await projectsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  assert.equal(collection.schema.length, 71, 'all non-title properties');
  assert.equal(schema.length, 71);
  const counts = {};
  for (const c of collection.schema) counts[c.type] = (counts[c.type] || 0) + 1;
  assert.deepEqual(counts, {
    text: 17,
    select: 9,
    status: 1,
    'multi-select': 4,
    date: 7,
    url: 3,
    number: 1,
    boolean: 4,
    relation: 13,
    rollup: 8,
    formula: 4,
  });
  const status = collection.schema.find((c) => c.name === 'Status');
  assert.deepEqual(status.groups[1].options, ['Doing', 'Ongoing', 'Waiting', 'Blocked']);
  const rollup = collection.schema.find((c) => c.name === 'Dev Log Count');
  assert.deepEqual(rollup.rollup, {
    relation: 'Dev Logs',
    property: '',
    aggregation: 'count',
  });
  assert.equal(rollup.read_only, true);
  assert.equal(collection.schema.find((c) => c.name === 'Progress').formula, 'notion:Progress');
  assert.equal(collection.schema.find((c) => c.name === 'Tasks').target, 'collection://tasks');
  assert.equal(collection.schema.find((c) => c.name === 'Owner').notion_type, 'person');
  const { rows, views } = await collectionMembers(db, parent.id);
  assert.equal(rows.length, 5);
  assert.equal(views.length, 4, 'saved views are child notes but not rows');
  const nf = rows.find((r) => r.title === 'PRJ | NoteForge');
  assert.deepEqual(nf.fields.Tasks, ['[[Task A]]', '[[Task B]]']);
  assert.equal((await listCollections(db)).length, 1);
});

test('DB | Grokbots: All Bots table, By Lifecycle board, Profile Queue filtered view', async () => {
  const db = await openDb();
  const { parent, views } = await grokbotsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const { rows, views: saved } = await collectionMembers(db, parent.id);
  assert.deepEqual(saved.map((v) => v.title).sort(), ['All Bots', 'By Lifecycle', 'Profile Queue']);

  const all = await readView(db.getNote(views['All Bots'].id));
  assert.equal(all.type, 'table');
  assert.equal(all.collectionId, parent.id);
  assert.deepEqual(titles(applyView(rows, all, collection)), [
    'Genlock',
    'Ground Lift',
    'Matrix SBD',
    'Ops Hub Bot',
    'Scaler (3D)',
  ]);

  const board = await readView(db.getNote(views['By Lifecycle'].id));
  assert.equal(board.type, 'board');
  assert.equal(board.groupBy, 'Lifecycle');
  const groups = groupRows(applyView(rows, board, collection), board.groupBy, collection);
  assert.deepEqual(
    groups.map((g) => [g.label, titles(g.rows)]),
    [
      ['Active', ['Genlock', 'Ground Lift', 'Scaler (3D)']],
      ['Paused', ['Matrix SBD']],
      ['Retired', ['Ops Hub Bot']],
    ],
  );

  const queue = await readView(db.getNote(views['Profile Queue'].id));
  assert.deepEqual(queue.filters, [
    {
      property: 'Profile Status',
      op: 'equals',
      values: ['Needs review', 'Update needed'],
    },
  ]);
  assert.deepEqual(titles(applyView(rows, queue, collection)), ['Genlock', 'Matrix SBD', 'Scaler (3D)']);
});

test('filters: equals (any-of), not_equals, contains, not_empty, empty; sorts asc/desc with blanks last', async () => {
  const db = await openDb();
  const { parent } = await grokbotsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const { rows } = await collectionMembers(db, parent.id);
  const run = (filters, sorts = []) => titles(applyView(rows, { filters, sorts }, collection));
  assert.deepEqual(run([{ property: 'Lifecycle', op: 'equals', values: ['Paused'] }]), ['Matrix SBD']);
  assert.deepEqual(run([{ property: 'Lifecycle', op: 'not_equals', values: ['Active'] }]), [
    'Matrix SBD',
    'Ops Hub Bot',
  ]);
  assert.deepEqual(
    run([{ property: 'Lane', op: 'contains', values: ['fmp'] }]),
    ['Genlock', 'Matrix SBD', 'Scaler (3D)'].filter((t) => t !== 'Matrix SBD'),
  );
  assert.deepEqual(run([{ property: 'Lane', op: 'empty', values: [] }]), ['Matrix SBD', 'Ops Hub Bot']);
  assert.deepEqual(run([{ property: 'Lane', op: 'not_empty', values: [] }]), ['Genlock', 'Ground Lift', 'Scaler (3D)']);
  assert.deepEqual(run([{ property: 'Owner', op: 'equals', values: ['dave'] }]).length, 5, 'case-insensitive');
  assert.deepEqual(run([], [{ property: 'Lifecycle', direction: 'desc' }]).slice(0, 1), ['Ops Hub Bot']);
  assert.deepEqual(
    run([], [{ property: 'Lane', direction: 'asc' }]).at(-1),
    'Ops Hub Bot',
    'blank multi-select sorts last',
  );
});

test('inline cell edits write the child frontmatter through the normal save path and survive reload', async () => {
  const db = await openDb();
  const { parent } = await grokbotsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const { rows } = await collectionMembers(db, parent.id);
  const genlock = rows.find((r) => r.title === 'Genlock');
  await setRowCell(db, genlock.id, columnFor(collection, 'Profile Status'), 'Current');
  await setRowCell(db, genlock.id, columnFor(collection, 'Last Reviewed'), '2026-12-20');
  await setRowCell(db, genlock.id, columnFor(collection, 'Pinned'), true);
  await setRowCell(db, genlock.id, columnFor(collection, 'Lane'), 'FMP, AV');
  await setRowCell(db, genlock.id, columnFor(collection, TITLE_COLUMN), 'Genlock (FMP)');
  await db.flush();
  const props = await fm(db.getNote(genlock.id));
  assert.equal(props.get('Profile Status'), 'Current');
  assert.equal(props.get('Last Reviewed'), '2026-12-20');
  assert.equal(props.get('Pinned'), true);
  assert.deepEqual([...props.get('Lane')], ['FMP', 'AV']);
  assert.equal(db.getNote(genlock.id).title, 'Genlock (FMP)');
  assert.ok(db.getNote(genlock.id).content.startsWith('---'), 'frontmatter stays leading');

  await setRowCell(db, genlock.id, columnFor(collection, 'Profile Status'), '');
  assert.equal((await fm(db.getNote(genlock.id))).has('Profile Status'), false, 'blank clears the property');
  await assert.rejects(setRowCell(db, genlock.id, columnFor(collection, 'Last Reviewed'), 'not a date'), /date/);
  await assert.rejects(setRowCell(db, genlock.id, columnFor(collection, TITLE_COLUMN), 'Ground Lift'), /./);

  // Board card move updates the grouping property durably.
  await moveRowToGroup(db, genlock.id, 'Lifecycle', 'Paused', collection);
  await db.flush();
  assert.equal((await fm(db.getNote(genlock.id))).get('Lifecycle'), 'Paused');
  await moveRowToGroup(db, genlock.id, 'Lifecycle', '__none__', collection);
  assert.equal((await fm(db.getNote(genlock.id))).has('Lifecycle'), false);
});

test('new row is a child note with collection defaults; saved views round-trip filters, sorts, grouping, visible columns', async () => {
  const db = await openDb();
  const parent = await createCollection(db, {
    title: 'DB | Tasks',
    schema: [{ name: 'Status', type: 'status', options: ['Todo', 'Done'] }],
    defaults: { Status: 'Todo' },
  });
  const row = await createRow(db, parent.id, { title: 'Write tests' });
  assert.equal(row.parentId, parent.id);
  assert.equal((await fm(row)).get('Status'), 'Todo');

  const view = await createView(db, parent.id, {
    title: 'Open',
    type: 'table',
    filters: [{ property: 'Status', op: 'not_equals', values: ['Done'] }],
    sorts: [{ property: 'Title', direction: 'desc' }],
    columns: ['Status'],
  });
  let saved = await readView(db.getNote(view.id));
  assert.deepEqual(saved.filters, [{ property: 'Status', op: 'not_equals', values: ['Done'] }]);
  assert.deepEqual(saved.sorts, [{ property: 'Title', direction: 'desc' }]);
  assert.deepEqual(saved.columns, ['Status']);
  await updateView(db, view.id, {
    type: 'board',
    filters: [],
    sorts: [],
    groupBy: 'Status',
    columns: null,
  });
  saved = await readView(db.getNote(view.id));
  assert.equal(saved.type, 'board');
  assert.equal(saved.groupBy, 'Status');
  assert.deepEqual(saved.filters, []);
  assert.equal(saved.columns, null);
  assert.deepEqual(await locateNote(db, view.id), {
    kind: 'view',
    collectionId: parent.id,
    viewId: view.id,
  });
  assert.deepEqual(await locateNote(db, row.id), {
    kind: 'row',
    collectionId: parent.id,
    viewId: null,
  });
  assert.deepEqual(await locateNote(db, parent.id), {
    kind: 'collection',
    collectionId: parent.id,
    viewId: null,
  });
});

test('DB | Projects & Software stress test: wide schema, visibleColumns, status board groups, relation links, read-only rollups', async () => {
  const db = await openDb();
  const { parent, views } = await projectsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const { rows } = await collectionMembers(db, parent.id);

  const active = await readView(db.getNote(views.active.id));
  assert.deepEqual(visibleColumns(collection, active), ['Title', 'Status', 'Priority', 'Health', 'Next Step']);
  assert.equal(visibleColumns(collection, { columns: null }).length, 72, 'no visibleColumns shows Title + 71');
  const activeRows = applyView(rows, active, collection);
  assert.ok(!titles(activeRows).includes('PRJ | Old Thing'), 'Archived = false filter');
  assert.equal(activeRows.length, 4);

  const blocked = await readView(db.getNote(views.blocked.id));
  assert.deepEqual(titles(applyView(rows, blocked, collection)), ['PRJ | FMP Suite']);
  const missing = await readView(db.getNote(views.missingRole.id));
  assert.equal(applyView(rows, missing, collection).length, 5);

  const board = await readView(db.getNote(views.board.id));
  const groups = groupRows(rows, board.groupBy, collection);
  assert.deepEqual(
    groups.map((g) => g.label),
    [
      'TMP',
      'Planned',
      'On Hold',
      'Doing',
      'Ongoing',
      'Waiting',
      'Blocked',
      'Done',
      'Archived',
      'Cancelled',
      'No value',
    ],
  );
  assert.deepEqual(titles(groups.find((g) => g.label === 'No value').rows), ['PRJ | Someday']);

  const nf = rows.find((r) => r.title === 'PRJ | NoteForge');
  await moveRowToGroup(db, nf.id, 'Status', 'Waiting', collection);
  assert.equal((await fm(db.getNote(nf.id))).get('Status'), 'Waiting');
  await setRowCell(db, nf.id, columnFor(collection, 'Tasks'), 'Task A, Task D');
  assert.deepEqual(
    [...(await fm(db.getNote(nf.id))).get('Tasks')],
    ['[[Task A]]', '[[Task D]]'],
    'relations stored as wikilinks',
  );
  await assert.rejects(setRowCell(db, nf.id, columnFor(collection, 'Dev Log Count'), '5'), /read-only/);
  await assert.rejects(setRowCell(db, nf.id, columnFor(collection, 'Progress'), '5'), /read-only/);
  await setRowCell(db, nf.id, columnFor(collection, 'Budget'), '$1,200');
  assert.equal((await fm(db.getNote(nf.id))).get('Budget'), 1200);
  await assert.rejects(setRowCell(db, nf.id, columnFor(collection, 'Hub Page'), 'javascript:alert(1)'), /http/);
});

// --- Notion importer -----------------------------------------------------

test('CSV parser handles BOM, quoted commas, doubled quotes, CRLF and embedded newlines', () => {
  const csv = '\uFEFFName,Notes,Tags\r\n"Bot, One","He said ""hi""\nsecond line","A, B"\r\nTwo,,\r\n';
  assert.deepEqual(parseCsv(csv), [
    ['Name', 'Notes', 'Tags'],
    ['Bot, One', 'He said "hi"\nsecond line', 'A, B'],
    ['Two', '', ''],
  ]);
  const { headers, records } = csvRecords('Name,Name\nx,y');
  assert.deepEqual(headers, ['Name', 'Name (2)']);
  assert.equal(records[0]['Name (2)'], 'y');
});

test('Notion dates parse ISO, long month and slash forms (range start)', () => {
  assert.equal(parseNotionDate('2026-12-20'), '2026-12-20');
  assert.equal(parseNotionDate('December 3, 2026 4:05 PM'), '2026-12-03');
  assert.equal(parseNotionDate('December 3, 2026 → December 5, 2026'), '2026-12-03');
  assert.equal(parseNotionDate('2026/01/09'), '2026-01-09');
  assert.equal(parseNotionDate('Someday'), null);
  assert.equal(parseNotionRange('December 3, 2026 → December 5, 2026'), '2026-12-03/2026-12-05');
  assert.equal(parseNotionRange('December 3, 2026'), '2026-12-03');
  assert.equal(parseNotionRange('Someday'), null);
});

const GROKBOTS_CSV = [
  'Name,Lifecycle,Profile Status,Lane,Last Reviewed,Pinned,Profile URL,Score,Tasks',
  'Ground Lift,Active,Current,"NoteForge, AV",2026-12-18,Yes,https://example.com/gl,4,"Task A (https://www.notion.so/Task-A-1111111111111111111111111111aaaa)"',
  'Genlock,Active,Needs review,FMP,"December 1, 2026",No,https://example.com/genlock,2,',
  '"Scaler (3D)",Paused,Update needed,"FMP, AV",,Yes,,7,',
  '"Bot, with comma",Retired,Current,,2026-11-30,No,,',
].join('\r\n');

test('importer infers schema types and options from a Notion CSV', () => {
  const { headers, records } = csvRecords(GROKBOTS_CSV);
  const { titleColumn, schema } = inferSchema(headers, records);
  assert.equal(titleColumn, 'Name');
  const type = (name) => schema.find((c) => c.name === name);
  assert.equal(type('Lifecycle').type, 'select');
  assert.deepEqual(type('Lifecycle').options, ['Active', 'Paused', 'Retired']);
  assert.equal(type('Lane').type, 'multi-select');
  assert.equal(type('Last Reviewed').type, 'date');
  assert.equal(type('Pinned').type, 'boolean');
  assert.equal(type('Profile URL').type, 'url');
  assert.equal(type('Score').type, 'number');
  assert.equal(type('Tasks').type, 'relation');
});

const GENLOCK_MD = `# Genlock

Lifecycle: Active
Profile Status: Needs review

## Role

Owns fmp-suite. See [Ground Lift](Ground%20Lift%20abcdefabcdefabcdefabcdefabcdef12.md) and [Scaler (3D)](https://www.notion.so/Scaler-3D-2222222222222222222222222222bbbb).

> 💡 Callout stays as written.

<details>
<summary>Toggle</summary>

- item one
- item two

</details>

| Col | Val |
| --- | --- |
| a | [[Already Linked]] |

Bare link: https://www.notion.so/workspace/Matrix-SBD-3333333333333333333333333333cccc

External [site](https://example.com/page) stays.
`;

test('mention and Notion link rewriting to [[wikilinks]] leaves code, images and external links alone', () => {
  const out = notionLinksToWikilinks(
    '[A](A%20aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md) ![img](B%20bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.md) `[C](C cccccccccccccccccccccccccccccccc.md)`\n```\n[D](D dddddddddddddddddddddddddddddddd.md)\n```',
  );
  assert.equal(
    out,
    '[[A]] ![img](B%20bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.md) `[C](C cccccccccccccccccccccccccccccccc.md)`\n```\n[D](D dddddddddddddddddddddddddddddddd.md)\n```',
  );
  const page = splitNotionPage(GENLOCK_MD);
  assert.equal(page.title, 'Genlock');
  assert.ok(page.body.startsWith('## Role'), 'property lines under the title are dropped');
});

test('import creates a collection + rows with typed frontmatter, notion_id, relation ids and converted bodies', async () => {
  const db = await openDb();
  const summary = await importNotionDatabase(db, {
    csv: GROKBOTS_CSV,
    source: 'DB  Grokbots.csv',
    title: 'DB | Grokbots',
    files: [
      { name: 'Genlock 0123456789abcdef0123456789abcdef.md', text: GENLOCK_MD },
      {
        name: 'Scaler (3D) 2222222222222222222222222222bbbb.md',
        text: '# Scaler (3D)\n\nBody only.\n',
      },
      {
        name: 'Orphan 4444444444444444444444444444dddd.md',
        text: '# Orphan\n',
      },
    ],
  });
  assert.equal(summary.created, 4);
  assert.equal(summary.bodies, 2);
  assert.ok(summary.warnings.some((w) => w.includes('Orphan')));

  const collection = await readCollection(db.getNote(summary.collectionId));
  assert.equal(collection.title, 'DB | Grokbots');
  const { rows, views } = await collectionMembers(db, collection.id);
  assert.equal(rows.length, 4);
  assert.deepEqual(views.map((v) => v.title).sort(), ['All Bots', 'By Lifecycle', 'Profile Queue']);

  const genlock = db.getNote(rows.find((r) => r.title === 'Genlock').id);
  const props = await fm(genlock);
  assert.equal(props.get('notion_id'), '0123456789abcdef0123456789abcdef');
  assert.equal(props.get('notion_source'), 'Genlock 0123456789abcdef0123456789abcdef.md');
  assert.equal(props.get('Last Reviewed'), '2026-12-01');
  assert.equal(props.get('Pinned'), false);
  assert.equal(genlock.parentId, collection.id);
  assert.ok(genlock.content.includes('[[Ground Lift]]'));
  assert.ok(genlock.content.includes('[[Scaler (3D)]]'));
  assert.ok(genlock.content.includes('[[Matrix SBD]]'), 'bare Notion URL uses its slug title');
  assert.ok(genlock.content.includes('> 💡 Callout stays as written.'));
  assert.ok(genlock.content.includes('<summary>Toggle</summary>'));
  assert.ok(genlock.content.includes('| a | [[Already Linked]] |'));
  assert.ok(genlock.content.includes('[site](https://example.com/page)'));
  assert.ok(!genlock.content.split('\n---\n')[1].includes('Profile Status:'), 'duplicate property block removed');

  const gl = rows.find((r) => r.title === 'Ground Lift');
  assert.deepEqual(gl.fields.Lane, ['NoteForge', 'AV']);
  assert.deepEqual(gl.fields.Tasks, ['[[Task A]]']);
  assert.deepEqual(gl.fields.notion_relations.Tasks, [
    { title: 'Task A', notion_id: '1111111111111111111111111111aaaa' },
  ]);
  assert.equal(gl.fields.Score, 4);
  assert.ok(rows.some((r) => r.title === 'Bot, with comma'));

  // Re-import updates instead of duplicating.
  const again = await importNotionDatabase(db, {
    csv: GROKBOTS_CSV.replace('Genlock,Active,Needs review', 'Genlock,Active,Current'),
    title: 'DB | Grokbots',
  });
  assert.equal(again.collectionId, collection.id);
  assert.equal(again.created, 0);
  assert.equal((await collectionMembers(db, collection.id)).rows.length, 4);
  const updated = (await collectionMembers(db, collection.id)).rows.find((r) => r.title === 'Genlock');
  assert.equal(updated.fields['Profile Status'], 'Current');
  assert.equal(
    updated.fields.notion_id,
    '0123456789abcdef0123456789abcdef',
    'notion_id kept when CSV has no page file',
  );
});

test('import of a wide Projects & Software CSV keeps relation wikilinks and ids for later relation rebuilds', async () => {
  const db = await openDb();
  const csv =
    '\uFEFFName,Status,Priority,Archived,Tasks,Owner,Budget,Created\n' +
    'PRJ | NoteForge,Doing,High,No,"TASK | A (https://www.notion.so/TASK-A-5555555555555555555555555555eeee), TASK | B (https://www.notion.so/TASK-B-6666666666666666666666666666ffff)",Dave,"$1,200","December 1, 2026 9:00 AM"\n' +
    'PRJ | FMP Suite,Blocked,Urgent,No,,Dave,,\n';
  const summary = await importNotionDatabase(db, {
    csv,
    source: 'DB  Projects  Software 77777777777777777777777777777777_all.csv',
  });
  assert.equal(summary.created, 2);
  const collection = await readCollection(db.getNote(summary.collectionId));
  assert.equal(collection.title, 'DB  Projects  Software');
  const { rows, views } = await collectionMembers(db, collection.id);
  const nf = rows.find((r) => r.title === 'PRJ | NoteForge');
  assert.deepEqual(nf.fields.Tasks, ['[[TASK - A]]', '[[TASK - B]]']);
  assert.equal(nf.fields.notion_relations.Tasks[1].notion_id, '6666666666666666666666666666ffff');
  assert.equal(nf.fields.Budget, 1200);
  assert.equal(nf.fields.Created, '2026-12-01');
  assert.equal(nf.fields.Archived, false);
  assert.ok(
    views.some((v) => v.type === 'board' && v.groupBy === 'Status'),
    'status board starter view',
  );
  assert.equal(collection.schema.find((c) => c.name === 'Status').type, 'status');
});

test('column widths round-trip through view_column_widths and are clamped', async () => {
  const db = await openDb();
  const { parent, views } = await grokbotsFixture(db);
  const view = views['All Bots'];
  await updateView(db, view.id, {
    type: 'table',
    filters: [],
    sorts: [],
    columns: null,
    widths: { Owner: 220.4, Lane: 10, Pinned: 5000, Lifecycle: 'wide' },
  });
  const saved = await readView(db.getNote(view.id));
  assert.deepEqual(saved.widths, {
    Owner: 220,
    Lane: MIN_COLUMN_WIDTH,
    Pinned: MAX_COLUMN_WIDTH,
  });
  assert.match(db.getNote(view.id).content, /view_column_widths:/);
  await updateView(db, view.id, {
    type: 'table',
    filters: [],
    sorts: [],
    columns: null,
    widths: {},
  });
  assert.deepEqual((await readView(db.getNote(view.id))).widths, {});
  assert.doesNotMatch(db.getNote(view.id).content, /view_column_widths:/, 'empty widths are removed');
  assert.equal(parent.id, (await readView(db.getNote(view.id))).collectionId);
  assert.deepEqual(readWidths(null), {});
  assert.deepEqual(readWidths(['Owner']), {});
});

test('column reorder moves a column before another or by one step, keeping Title first', () => {
  const shown = ['Title', 'Lifecycle', 'Owner', 'Lane'];
  assert.deepEqual(reorderColumns(shown, 'Lane', 'Lifecycle'), ['Title', 'Lane', 'Lifecycle', 'Owner']);
  assert.deepEqual(reorderColumns(shown, 'Lifecycle', null), ['Title', 'Owner', 'Lane', 'Lifecycle']);
  assert.deepEqual(reorderColumns(shown, 'Owner', 'Title'), ['Title', 'Owner', 'Lifecycle', 'Lane']);
  assert.deepEqual(reorderColumns(shown, 'Title', null), shown, 'Title stays pinned first');
  assert.deepEqual(shiftColumn(shown, 'Owner', -1), ['Title', 'Owner', 'Lifecycle', 'Lane']);
  assert.deepEqual(shiftColumn(shown, 'Lifecycle', -1), shown, 'cannot move left of Title');
  assert.deepEqual(shiftColumn(shown, 'Lane', 1), shown, 'cannot move past the end');
  assert.deepEqual(shiftColumn(shown, 'Lane', -1), ['Title', 'Lifecycle', 'Lane', 'Owner']);
});

test('reordered columns persist in view_columns and drive visibleColumns order', async () => {
  const db = await openDb();
  const { parent, views } = await grokbotsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const view = views['All Bots'];
  const order = reorderColumns(visibleColumns(collection, await readView(db.getNote(view.id))), 'Pinned', 'Lifecycle');
  await updateView(db, view.id, {
    type: 'table',
    filters: [],
    sorts: [],
    columns: order,
  });
  const saved = await readView(db.getNote(view.id));
  assert.deepEqual(visibleColumns(collection, saved), [
    'Title',
    'Pinned',
    'Lifecycle',
    'Profile Status',
    'Owner',
    'Lane',
    'Last Reviewed',
  ]);
});

test('inline cell edit changes the row NFM frontmatter and leaves other properties intact', async () => {
  const db = await openDb();
  const { parent } = await grokbotsFixture(db);
  const collection = await readCollection(db.getNote(parent.id));
  const { rows } = await collectionMembers(db, parent.id);
  const scaler = rows.find((r) => r.title === 'Scaler (3D)');
  const before = db.getNote(scaler.id).content;
  await setRowCell(db, scaler.id, columnFor(collection, 'Owner'), 'Genlock');
  const after = db.getNote(scaler.id).content;
  assert.notEqual(after, before);
  assert.match(
    after,
    /^---\n[\s\S]*\nOwner: Genlock\n[\s\S]*\n---/,
    'Owner is written into the leading NFM frontmatter',
  );
  assert.equal((await fm(db.getNote(scaler.id))).get('Lifecycle'), 'Active');
});

test('virtualization window math: all rows up to 200, a bounded window with spacers for 500', () => {
  assert.equal(VIRTUAL_THRESHOLD, 200);
  assert.deepEqual(virtualWindow(200, 5000, 600, 32), {
    start: 0,
    end: 200,
    top: 0,
    bottom: 0,
  });
  const top = virtualWindow(500, 0, 600, 32);
  assert.equal(top.start, 0);
  assert.ok(top.end < 60, 'only the viewport plus overscan renders at the top');
  assert.equal(top.top, 0);
  assert.equal(top.bottom, (500 - top.end) * 32);
  const mid = virtualWindow(500, 32 * 250, 600, 32);
  assert.equal(mid.start, 242);
  assert.ok(mid.start < 250 && mid.end > 250 + 600 / 32, 'window covers the viewport');
  assert.equal(mid.top, mid.start * 32);
  assert.equal(mid.top + (mid.end - mid.start) * 32 + mid.bottom, 500 * 32, 'spacers keep the scroll height');
  const end = virtualWindow(500, 32 * 500, 600, 32);
  assert.equal(end.end, 500);
  assert.equal(end.bottom, 0);
  assert.ok(end.end - end.start < 60);
  assert.deepEqual(
    virtualWindow(500, 0, 600, 0),
    { start: 0, end: 500, top: 0, bottom: 0 },
    'unmeasured rows render all',
  );
});

test('500-row collection: filters, sorts and a saved view stay correct at scale', async () => {
  const db = await openDb();
  const parent = await createCollection(db, {
    title: 'DB | Big',
    schema: [
      { name: 'Status', type: 'select', options: ['Open', 'Done'] },
      { name: 'Score', type: 'number' },
    ],
  });
  for (let i = 0; i < 500; i++)
    await createRow(db, parent.id, {
      title: 'Row ' + String(i).padStart(3, '0'),
      fields: { Status: i % 2 ? 'Done' : 'Open', Score: 500 - i },
    });
  const collection = await readCollection(db.getNote(parent.id));
  const { rows } = await collectionMembers(db, parent.id);
  assert.equal(rows.length, 500);
  const open = applyView(
    rows,
    {
      filters: [{ property: 'Status', op: 'equals', values: ['Open'] }],
      sorts: [],
    },
    collection,
  );
  assert.equal(open.length, 250);
  const sorted = applyView(rows, { filters: [], sorts: [{ property: 'Score', direction: 'asc' }] }, collection);
  assert.equal(sorted[0].fields.Score, 1);
  assert.equal(sorted.at(-1).fields.Score, 500);
});

// Q-006: board card moves between select/status lanes, including the No value lane.
test('Q-006 board lanes: every select/status option is a lane, moves write frontmatter, No value clears it', async () => {
  const db = await openDb();
  const parent = await createCollection(db, {
    title: 'DB | Board',
    schema: [
      { name: 'Stage', type: 'status', options: ['Todo', 'Doing', 'Done'] },
      { name: 'Kind', type: 'select', options: ['Bug', 'Feature'] },
    ],
  });
  const a = await createRow(db, parent.id, {
    title: 'Card A',
    fields: { Stage: 'Todo', Kind: 'Bug' },
  });
  const b = await createRow(db, parent.id, {
    title: 'Card B',
    fields: { Stage: 'Done' },
  });
  let collection = await readCollection(db.getNote(parent.id));
  let { rows } = await collectionMembers(db, parent.id);

  // Lanes follow the option order, and the empty No value lane exists for drops.
  let lanes = groupRows(rows, 'Stage', collection);
  assert.deepEqual(
    lanes.map((g) => [g.label, g.rows.map((r) => r.title)]),
    [
      ['Todo', ['Card A']],
      ['Doing', []],
      ['Done', ['Card B']],
    ],
  );
  lanes = groupRows(rows, 'Kind', collection);
  assert.deepEqual(
    lanes.map((g) => [g.value, g.rows.map((r) => r.title)]),
    [
      ['Bug', ['Card A']],
      ['Feature', []],
      ['__none__', ['Card B']],
    ],
  );

  // Move into an empty lane, then into No value (clears the property), then back.
  await moveRowToGroup(db, a.id, 'Stage', 'Doing', collection);
  await db.flush();
  assert.match(db.getNote(a.id).content, /^---\n[\s\S]*Stage: Doing[\s\S]*\n---/);
  assert.equal((await fm(db.getNote(a.id))).get('Kind'), 'Bug', 'other properties are kept');
  await moveRowToGroup(db, a.id, 'Stage', '__none__', collection);
  assert.equal((await fm(db.getNote(a.id))).has('Stage'), false);
  ({ rows } = await collectionMembers(db, parent.id));
  assert.deepEqual(
    groupRows(rows, 'Stage', collection)
      .at(-1)
      .rows.map((r) => r.title)
      .sort(),
    ['Card A'],
  );
  await moveRowToGroup(db, b.id, 'Kind', 'Feature', collection);
  assert.equal((await fm(db.getNote(b.id))).get('Kind'), 'Feature');

  await db.flush();
});

test('Q-007: saved views support all six view types, dateBy/endDateBy, and view_type fallback', async () => {
  const db = await openDb();
  const parent = await createCollection(db, {
    title: 'DB | Roadmap',
    schema: [
      { name: 'Status', type: 'select', options: ['Todo', 'Done'] },
      { name: 'Start', type: 'date' },
      { name: 'End', type: 'date' },
    ],
  });
  const col = await readCollection(db.getNote(parent.id));
  assert.deepEqual(dateColumns(col), ['Start', 'End']);
  assert.deepEqual(VIEW_TYPES, ['table', 'board', 'list', 'gallery', 'calendar', 'timeline']);

  for (const type of VIEW_TYPES) {
    const note = await createView(db, parent.id, {
      title: 'View ' + type,
      type,
      dateBy: type === 'calendar' || type === 'timeline' ? 'Start' : null,
      endDateBy: type === 'timeline' ? 'End' : null,
    });
    assert.equal(hasMarker(note.content, 'noteforge_view'), true, 'hasMarker for ' + type);
    const parsed = await readView(db.getNote(note.id));
    assert.equal(parsed.type, type);
    assert.equal(parsed.dateBy, type === 'calendar' || type === 'timeline' ? 'Start' : null);
    assert.equal(parsed.endDateBy, type === 'timeline' ? 'End' : null);
  }

  // Fallback: noteforge_view: true + view_type: gallery
  const alt = await db.createNote({
    title: 'Alt Gallery',
    content: '---\nnoteforge_view: true\nview_type: gallery\n---\n',
    parentId: parent.id,
  });
  assert.equal((await readView(alt)).type, 'gallery');

  // readRow carries banner metadata for Gallery view covers
  const rowNote = await db.createNote({
    title: 'With Banner',
    content: '---\nStatus: Todo\n---\n',
    parentId: parent.id,
    banner: {
      type: 'gradient',
      value: 'linear-gradient(135deg, #112233, #445566)',
      position: 50,
    },
  });
  const row = await readRow(rowNote);
  assert.deepEqual(row.banner, {
    type: 'gradient',
    value: 'linear-gradient(135deg, #112233, #445566)',
    position: 50,
  });
});

test('Q-007: parseIsoDay, calendarMonth, and timelineLayout bucket and span dates cleanly', () => {
  assert.equal(parseIsoDay('2026-12-22'), '2026-12-22');
  assert.equal(parseIsoDay('2026-12-22T14:30:00Z'), '2026-12-22');
  assert.equal(parseIsoDay('not-a-date'), null);
  assert.equal(parseIsoDay(''), null);

  const rows = [
    {
      id: '1',
      title: 'Alpha',
      fields: { Start: '2026-12-05', End: '2026-12-10' },
    },
    {
      id: '2',
      title: 'Beta',
      fields: { Start: '2026-12-05', End: '2026-12-01' },
    }, // end < start clamps to start
    { id: '3', title: 'Next Year', fields: { Start: '2027-01-15' } },
    { id: '4', title: 'Unscheduled', fields: {} },
  ];

  const dec = calendarMonth(rows, 'Start', 2026, 11);
  assert.equal(dec.cells.length % 7, 0);
  assert.equal(
    dec.cells
      .find((c) => c.iso === '2026-12-05')
      .rows.map((r) => r.title)
      .join(','),
    'Alpha,Beta',
  );
  assert.deepEqual(
    dec.unscheduled.map((r) => r.title),
    ['Unscheduled'],
    'valid dates in other months are not unscheduled',
  );

  const jan = calendarMonth(rows, 'Start', 2027, 0);
  assert.deepEqual(
    jan.cells.find((c) => c.iso === '2027-01-15').rows.map((r) => r.title),
    ['Next Year'],
  );

  const tl = timelineLayout(rows, 'Start', 'End');
  assert.equal(tl.min, '2026-12-05');
  assert.equal(tl.max, '2027-01-15');
  assert.equal(tl.days, 42);
  assert.deepEqual(
    tl.items.map((i) => [i.row.title, i.start, i.end]),
    [
      ['Beta', '2026-12-05', '2026-12-05'],
      ['Alpha', '2026-12-05', '2026-12-10'],
      ['Next Year', '2027-01-15', '2027-01-15'],
    ],
  );
  assert.equal(tl.items[0].leftPct, 0);
  assert.ok(tl.items[1].widthPct > tl.items[0].widthPct, 'multi-day span is wider than single-day bar');
  assert.deepEqual(
    tl.unscheduled.map((r) => r.title),
    ['Unscheduled'],
  );
});
