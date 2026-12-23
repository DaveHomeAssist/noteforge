// Schema 7 beside the block records: typed properties, settings, the codec, the
// gateway that picks a schema, backups that hold records, and the edge index.
// Real IndexedDB coverage is in test/e2e/record-vault.spec.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BackupError, createBackup, createRestorePreview, serializeBackup, verifyBackup } from '../src/core/backup.js';
import { Database } from '../src/core/database.js';
import { EdgeIndex } from '../src/core/edge-index.js';
import { Note } from '../src/core/note.js';
import { activeIdentityKeys } from '../src/core/note-identity.js';
import {
  checkStoredNote,
  isStoredRecord,
  migrateToRecords,
  openNote,
  openSnapshot,
  readStoredNote,
  storeMutation,
  storeNote,
} from '../src/core/record-codec.js';
import { typeFrontmatter } from '../src/core/property-records.js';
import {
  declaredType,
  inferType,
  PROPERTY_TYPES,
  readAs,
  readDateRange,
  relationTargets,
  writeDateRange,
} from '../src/core/property-types.js';
import {
  readSettings,
  SETTINGS,
  settingProblems,
  storedSettingKey,
  storeSettings,
} from '../src/core/settings-record.js';
import { VaultGateway } from '../src/core/vault-gateway.js';
import { DEFAULT_SETTINGS } from '../src/ui/settings.js';
import { randomMarkdown, seededRandom } from './support/random-markdown.mjs';

const AT = '2026-09-01T00:00:00.000Z';
const note = (id, content, extra = {}) =>
  new Note({ id, title: id, content, createdAt: AT, updatedAt: AT, ...extra }).toJSON();

test('every roadmap property type exists and accepts a real value', () => {
  const samples = {
    text: 'a',
    number: 1.5,
    checkbox: false,
    date: '2026-12-01',
    'date-range': '2026-12-01/2026-12-05',
    select: 'Open',
    status: 'Done',
    'multi-select': ['a', 'b'],
    url: 'https://example.test/a',
    email: 'a@example.test',
    phone: '+1 215 555 0100',
    relation: '[[Client]]',
    person: ['Ann'],
    files: [{ url: 'https://example.test/f' }],
    icon: '🎬',
    rollup: 3,
    formula: 'x',
    'created-time': AT,
    'edited-time': AT,
    json: { a: 1 },
  };
  assert.deepEqual(Object.keys(samples).sort(), Object.keys(PROPERTY_TYPES).sort());
  for (const [type, value] of Object.entries(samples)) assert.equal(PROPERTY_TYPES[type](value), true, type);
});

test('a value alone decides its stored type', () => {
  const cases = [
    ['x', true, 'checkbox'],
    ['x', 3, 'number'],
    ['x', '2026-12-01', 'date'],
    ['x', '2026-13-01', 'text'],
    ['x', '2026-12-01/2026-12-05', 'date-range'],
    ['x', '2026-12-05/2026-12-01', 'text'],
    ['x', '[[A]]', 'relation'],
    ['x', ['[[A]]', '[[B|b]]'], 'relation'],
    ['x', ['[[A]]', 'b'], 'multi-select'],
    ['x', [], 'multi-select'],
    ['x', [1], 'json'],
    ['x', { a: 1 }, 'json'],
    ['x', null, 'text'],
    ['x', 'https://example.test', 'url'],
    ['x', 'javascript:alert(1)', 'text'],
    ['x', 'a@example.test', 'email'],
    ['icon', '🎬', 'icon'],
    ['status', 'Open', 'status'],
    ['type', 'deal', 'select'],
    ['x', 'words', 'text'],
  ];
  for (const [key, value, type] of cases) assert.equal(inferType(key, value), type, JSON.stringify([key, value]));
});

test('date ranges read and write as ISO intervals', () => {
  assert.deepEqual(readDateRange('2026-12-01/2026-12-05'), { start: '2026-12-01', end: '2026-12-05' });
  assert.equal(writeDateRange('2026-12-01', '2026-12-05'), '2026-12-01/2026-12-05');
  for (const bad of ['', null, '2026-12-01', '2026-02-30/2026-03-01', 'a/b']) assert.equal(readDateRange(bad), null);
});

test('a declared column type reports a mismatch and never changes the value', () => {
  assert.equal(declaredType({ type: 'select', notion_type: 'status' }), 'status');
  assert.equal(declaredType({ type: 'boolean' }), 'checkbox');
  assert.equal(declaredType({ type: 'constructor' }), 'text');
  const record = { key: 'Due', type: 'text', value: 'soon' };
  assert.deepEqual(readAs(record, 'date'), {
    key: 'Due',
    type: 'date',
    value: 'soon',
    problem: 'Expected date, found text.',
  });
  assert.deepEqual(readAs({ key: 'Due', type: 'text', value: '' }, 'date'), { key: 'Due', type: 'date', value: '' });
  assert.deepEqual(relationTargets(['[[A|shown]]', '[[B#h]]', 'plain']), ['A', 'B']);
});

test('frontmatter keeps its bytes beside what they say', async () => {
  const src = '---\n# comment\nn: 7.50\nid: "0042"\nlist: [a, b]\nnested: {x: 1}\nbig: .inf\n---\n';
  assert.deepEqual(await typeFrontmatter(src), {
    src,
    props: [
      { key: 'n', type: 'number', value: 7.5 },
      { key: 'id', type: 'text', value: '0042' },
      { key: 'list', type: 'multi-select', value: ['a', 'b'] },
      { key: 'nested', type: 'json', value: { x: 1 } },
      { key: 'big', type: 'json' },
    ],
  });
  const broken = await typeFrontmatter('---\na: [1,\n---\n');
  assert.deepEqual([broken.props, typeof broken.invalid], [[], 'string']);
});

test('settings are stored under their owner and read back by name', () => {
  const values = { themeMode: 'dark', savedSearches: [], somethingNew: 1 };
  const stored = storeSettings(values);
  assert.deepEqual(stored, { 'app/themeMode': 'dark', 'space/savedSearches': [], 'space/somethingNew': 1 });
  assert.deepEqual(readSettings(stored), values);
  assert.equal(storedSettingKey('toString'), 'space/toString');
  assert.deepEqual(settingProblems({ themeMode: 3, savedSearches: [], somethingNew: 1 }), ['themeMode']);
});

test('every default setting is a known, valid setting', () => {
  for (const key of Object.keys(DEFAULT_SETTINGS)) assert.ok(Object.hasOwn(SETTINGS, key), key);
  assert.deepEqual(settingProblems(DEFAULT_SETTINGS), []);
});

test('a stored note has one text and one home for aliases', async () => {
  const plain = note('a', '---\naliases: [One, Two]\nnotion_id: abc\n---\nBody', {
    aliases: ['One', 'Two'],
    extra: { a: 1 },
  });
  const stored = await storeNote(plain);
  assert.equal(isStoredRecord(stored), true);
  assert.equal(Object.hasOwn(stored, 'content') || Object.hasOwn(stored, 'aliases'), false);
  assert.deepEqual(stored.record.front.props[1], { key: 'notion_id', type: 'text', value: 'abc' });
  assert.deepEqual(readStoredNote(stored), plain);
  assert.equal(JSON.stringify(openNote(stored)), JSON.stringify(plain), 'same key order as the app writes');
  assert.deepEqual(activeIdentityKeys(stored), activeIdentityKeys(plain));

  const apart = note('b', 'Body', { aliases: ['Only here'] });
  const kept = await storeNote(apart);
  assert.deepEqual(kept.aliases, ['Only here'], 'aliases the frontmatter does not state are never dropped');
  assert.deepEqual(readStoredNote(kept), apart);
  assert.deepEqual(activeIdentityKeys(kept), activeIdentityKeys(apart));
});

test('a stored note that disagrees with itself is reported', async () => {
  const stored = await storeNote(note('a', '---\nn: 1\n---\nBody'));
  assert.deepEqual(await checkStoredNote(stored), []);
  const typed = structuredClone(stored);
  typed.record.front.props[0].value = 2;
  assert.deepEqual(await checkStoredNote(typed), ['The typed properties do not match the frontmatter.']);
  const torn = structuredClone(stored);
  torn.record.blocks[0].text = '# Not a paragraph';
  assert.equal((await checkStoredNote(torn)).length > 0, true);
  assert.deepEqual(await checkStoredNote({}), ['The block record is missing.']);
  assert.throws(() => readStoredNote({ id: 'a', record: { v: 2, blocks: [] } }), /unsupported record format/);
});

test('a generated vault converts with zero differences and keeps known block IDs', async () => {
  const random = seededRandom(20261223);
  const notes = Array.from({ length: 200 }, (_, index) => note(`n${index}`, randomMarkdown(random)));
  const input = structuredClone(notes);
  const first = await migrateToRecords({ notes, config: { themeMode: 'dark' } });
  assert.deepEqual(notes, input, 'the input is not touched');
  assert.equal(first.schemaVersion, 7);
  assert.deepEqual(first.notes.map(openNote), notes);
  const again = await migrateToRecords({ notes }, { previous: new Map(first.notes.map((entry) => [entry.id, entry])) });
  assert.deepEqual(again.notes, first.notes);
});

test('a note that cannot be stored exactly stops the conversion', async () => {
  const bad = note('bad', 'Text', { record: 'taken' });
  await assert.rejects(migrateToRecords({ notes: [note('ok', 'Fine'), bad] }), {
    code: 'lossy_migration',
    noteId: 'bad',
  });
});

/** The storage surface the gateway uses, over one in-memory vault. */
function memoryVault({ notes, schemaVersion = 6 }) {
  const vault = {
    meta: { generation: 'g1', sequence: 1, schemaVersion },
    config: { values: {}, versions: {} },
    persistence: null,
    records: notes.map((value) => [value.id, { version: 1, value }]),
    conflicts: [],
  };
  const commits = [];
  return {
    vault,
    commits,
    readCurrentVault: async () => structuredClone(vault),
    readCurrentNotes: async (ids) => ids.map((id) => [id, structuredClone(new Map(vault.records).get(id))]),
    commitCurrentVault: async (mutation) => {
      commits.push(structuredClone(mutation));
      return { status: 'committed', meta: { ...vault.meta, sequence: vault.meta.sequence + 1 } };
    },
  };
}

test('a schema 6 vault is read and written exactly as before', async () => {
  const storage = memoryVault({ notes: [note('a', 'A')] });
  const gateway = new VaultGateway(() => storage);
  assert.deepEqual(await gateway.read(), storage.vault);
  const mutation = { generation: 'g1', notes: [{ id: 'a', expected: 1, value: note('a', 'B') }], config: [] };
  await gateway.commit(mutation, storage.vault.meta);
  assert.deepEqual(storage.commits, [mutation]);
});

test('a schema 7 write stores a record that continues the saved one', async () => {
  const saved = await storeNote(note('a', 'First\n\nSecond'));
  const storage = memoryVault({ notes: [saved], schemaVersion: 7 });
  const gateway = new VaultGateway(() => storage);
  assert.equal((await gateway.read()).records[0][1].value.content, 'First\n\nSecond');
  await gateway.commit(
    {
      generation: 'g1',
      notes: [{ id: 'a', expected: 1, value: note('a', 'First\n\nSecond, longer') }],
      config: [{ key: 'themeMode', expected: 0, value: 'dark' }],
    },
    storage.vault.meta,
  );
  const [{ notes, config }] = storage.commits;
  assert.deepEqual(
    notes[0].value.record.blocks.map((block) => block.id),
    saved.record.blocks.map((block) => block.id),
  );
  assert.equal(notes[0].value.record.blocks[1].text, 'Second, longer');
  assert.deepEqual(config, [{ key: 'app/themeMode', expected: 0, value: 'dark' }]);
});

test('setting versions from before the upgrade are not mistaken for current ones', () => {
  const opened = openSnapshot({
    meta: {},
    config: { values: { 'app/themeMode': 'dark' }, versions: { 'app/themeMode': 2, themeMode: 9 } },
    records: [],
    conflicts: [],
  });
  assert.deepEqual(opened.config, { values: { themeMode: 'dark' }, versions: { themeMode: 2 } });
});

test('a vault marked schema 7 that holds anything but records is refused with its source intact', async () => {
  const storage = memoryVault({ notes: [note('a', 'Not a record')], schemaVersion: 7 });
  await assert.rejects(new VaultGateway(() => storage).read(), (error) => {
    assert.match(error.message, /unsupported record format/);
    assert.deepEqual(error.recoverySource.vault, storage.vault);
    return true;
  });
});

test('a reviewed conflict is only applied while it is still the one reviewed', async () => {
  const saved = await storeNote(note('a', 'Saved'));
  const storage = memoryVault({ notes: [saved], schemaVersion: 7 });
  const draft = await storeNote(note('a', 'Draft'), saved);
  storage.vault.conflicts = [
    {
      id: 'c1',
      mutation: { generation: 'g1', notes: [{ id: 'a', expected: 0, value: draft }], config: [] },
      conflicts: [{ kind: 'note', id: 'a', current: { version: 1, value: saved } }],
    },
  ];
  const [shown] = (await new VaultGateway(() => storage).read()).conflicts;
  assert.equal(shown.mutation.notes[0].value.content, 'Draft');
  const plan = (fingerprint) => ({
    generation: 'g1',
    notes: [{ id: 'a', expected: 1, value: shown.mutation.notes[0].value }],
    config: [],
    resolution: { id: 'c1', action: 'use-draft', fingerprint },
  });
  const applied = await storeMutation(plan(JSON.stringify(shown)), storage);
  assert.equal(applied.resolution.fingerprint, JSON.stringify(storage.vault.conflicts[0]));
  assert.deepEqual(applied.notes[0].value, draft);
  const stale = await storeMutation(plan('something else'), storage);
  assert.equal(stale.resolution.fingerprint, 'something else');
});

const recordsState = async (notes, config = {}) => {
  const migrated = await migrateToRecords({ notes, config });
  return { schemaVersion: 7, notes: migrated.notes, config: migrated.config };
};

test('a records backup verifies, shows no differences and restores its records', async () => {
  const notes = [note('a', '---\naliases: [A1]\n---\nBody ^x', { aliases: ['A1'] }), note('b', 'B')];
  const state = await recordsState(notes, { themeMode: 'dark' });
  const backup = await verifyBackup(serializeBackup(await createBackup(state, { createdAt: AT })));
  const current = { schemaVersion: 7, notes, config: { themeMode: 'dark' } };
  const same = await createRestorePreview(current, backup);
  assert.deepEqual([same.summary.updateCount, same.summary.unchangedCount, same.summary.configChanged], [0, 2, false]);
  assert.deepEqual(same.schema, { before: 7, backup: 7, after: 7, changed: false, migrationRequired: false });
  assert.deepEqual(same.restoreState, JSON.parse(JSON.stringify(state)));
  const edited = await createRestorePreview(
    { ...current, notes: [note('a', 'Other', { aliases: ['A1'] }), notes[1]] },
    backup,
  );
  assert.deepEqual(
    edited.notes.updated.map((entry) => [entry.id, entry.fields]),
    [['a', ['content']]],
  );
  const ahead = await createRestorePreview({ ...current, schemaVersion: 6 }, backup);
  assert.deepEqual([ahead.schema.after, ahead.schema.changed], [7, true]);
});

test('an older backup previews against a records vault without reading as changed', async () => {
  const notes = [note('a', 'A')];
  const config = { frontmatterAliasMigration: { version: 1, status: 'complete', blocked: [] } };
  const backup = await createBackup({ schemaVersion: 6, notes, config }, { createdAt: AT });
  const preview = await createRestorePreview({ schemaVersion: 7, notes, config }, backup);
  assert.equal(preview.summary.unchangedCount, 1);
  assert.deepEqual(preview.schema, { before: 7, backup: 6, after: 7, changed: false, migrationRequired: true });
  assert.equal(preview.restoreState.schemaVersion, 6);
});

test('damaged or mislabelled records are refused before a restore', async () => {
  const state = await recordsState([note('a', '---\nn: 1\n---\nBody')]);
  const code = async (change) => {
    const next = structuredClone(state);
    change(next.notes[0]);
    try {
      await createRestorePreview(
        { schemaVersion: 7, notes: [], config: {} },
        await createBackup(next, { createdAt: AT }),
      );
      return null;
    } catch (error) {
      assert.ok(error instanceof BackupError, String(error));
      return error.code;
    }
  };
  assert.equal(await code(() => {}), null);
  assert.equal(await code((entry) => delete entry.record), 'INCOMPLETE_NOTE');
  assert.equal(await code((entry) => Object.assign(entry, { content: 'both' })), 'INVALID_NOTE');
  assert.equal(await code((entry) => Object.assign(entry.record.front.props[0], { value: 2 })), 'INVALID_RESTORE_NOTE');
  assert.equal(
    await code((entry) => Object.assign(entry.record.blocks[0], { text: '# Heading' })),
    'INVALID_RESTORE_NOTE',
  );
});

function linkedVault() {
  const values = new Map();
  const db = new Database({
    storageBackend: { load: async (key, fallback) => values.get(key) ?? fallback, save: async () => true },
  });
  db.createNote({ id: 'hub', title: 'Hub' });
  db.createNote({ id: 'client', title: 'Client', aliases: ['Acme'] });
  db.createNote({
    id: 'deal',
    title: 'Deal',
    parentId: 'hub',
    content:
      '---\nclient: "[[Acme]]"\nteam:\n  - "[[Hub]]"\nplain: [[Client]]\n---\n[[Client]] ![[Hub]] `[[Hub]]` [[Missing]]',
  });
  return db;
}
const shape = (edges) => edges.map(({ type, target, property }) => [type, target, property ?? null]);

test('one edge set holds the tree, links, embeds and relation properties', () => {
  const index = new EdgeIndex(linkedVault());
  assert.deepEqual(shape(index.from('deal')), [
    ['parent', 'hub', null],
    ['link', 'client', null],
    ['embed', 'hub', null],
    ['relation', 'client', 'client'],
    ['relation', 'hub', 'team'],
  ]);
  assert.deepEqual(
    index.to('client', 'relation').map((edge) => [edge.source, edge.via]),
    [['deal', 'alias']],
  );
  assert.deepEqual(
    index.to('hub', 'parent').map((edge) => edge.source),
    ['deal'],
  );
});

test('the edge index follows edits, moves and trash, and rebuilding finds nothing to correct', async () => {
  const db = linkedVault();
  await db.initializeKnowledgeIndex();
  assert.deepEqual(db.graph().edges, [
    { source: 'deal', target: 'client' },
    { source: 'deal', target: 'hub' },
  ]);
  const deal = db.getNote('deal');
  deal.update({ content: '[[Hub]] and [[Hub]]' });
  db.saveNote(deal, { captureRevision: false });
  db.setParent('deal', 'client');
  assert.deepEqual(db.backlinksFor('client'), []);
  assert.equal(db.backlinkOccurrencesFor('hub').length, 2);
  assert.deepEqual(await db.rebuildLinks(), { edges: 3, corrected: 0 });
  db.deleteNote('client');
  assert.deepEqual(await db.rebuildLinks(), { edges: 2, corrected: 0 });
});

test('rebuilding repairs a drifted index and says how much it corrected', async () => {
  const db = linkedVault();
  const index = await db.initializeKnowledgeIndex();
  index.edges.outgoing.get('deal').pop();
  index.edges.incoming.delete('client');
  assert.deepEqual(db.backlinksFor('client'), []);
  assert.deepEqual(await db.rebuildLinks(), { edges: 5, corrected: 1 });
  assert.deepEqual(
    db.backlinksFor('client').map((entry) => entry.id),
    ['deal'],
  );
});
