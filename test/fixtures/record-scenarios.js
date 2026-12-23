// Storage scenarios for schema 7, run against real IndexedDB in every browser by
// test/e2e/record-vault.spec.mjs. Each returns plain data for the spec to check.
// Loaded only by tests; never part of the application build.
import { RECORD_SCHEMA_VERSION } from '../../src/core/migrations.js';
import { createBackup, createRestorePreview, serializeBackup, verifyBackup } from '../../src/core/backup.js';
import { RecoveryService } from '../../src/core/recovery-service.js';
import { RevisionStore } from '../../src/core/revision-store.js';
import { checkStoredNote, readStoredNote } from '../../src/core/record-codec.js';
import { randomMarkdown, seededRandom } from '../support/random-markdown.mjs';
import { activeConflicts, Database, note, openVault, rawGet, rawKeys, rawPut, save, storage } from './vault-harness.js';

export { RECORD_SCHEMA_VERSION };

const COLLECTION = `---
type: collection
notion_id: 1f2e3d4c-0000-4000-8000-abcdefabcdef
collection:
  schema:
    - { key: Stage, type: select, options: [Open, Won] }
    - { key: Due, type: date }
  views:
    - { id: v1, name: Board, type: board, group: Stage }
---
Pipeline overview`;
const ROW = `---
notion_id: "9a8b7c6d-0000-4000-8000-abcdefabcdef"
Stage: Won
Due: 2026-12-01
Paid: true
Hours: 7.50
Client: "[[Pipeline]]"
aliases: [Deal A, "Deal: B"]
---

# Heading ^h1

- one
- [ ] two
\t- odd indent

| a | b |
|---|---|
| 1 | 2 |

\`\`\`js
const a = 1;
\`\`\`
> quote   
`;

/** Hand-made notes that carry everything Collections and imports depend on. */
export function fixtureNotes() {
  return [
    note('pipeline', COLLECTION, { title: 'Pipeline' }),
    note('row', ROW, { title: 'Row', parentId: 'pipeline', aliases: ['Deal A', 'Deal: B'], tags: ['x'], pinned: true }),
    note('crlf', 'One\r\n\r\nTwo\r\n', { title: 'Windows' }),
    note('empty', '', { title: 'Empty' }),
    note('broken-yaml', '---\na: [1,\n---\nBody', { title: 'Broken YAML', aliases: ['Kept alias'] }),
    note('trashed', 'Gone [[Row]]', { title: 'Trashed', deletedAt: '2026-09-02T00:00:00.000Z' }),
    note('archived', 'Kept', { title: 'Archived', archivedAt: '2026-09-02T00:00:00.000Z' }),
    note('future', 'Extra field', { title: 'Future', cover: { kind: 'x' }, zeta: [1, null] }),
  ];
}

export function generatedNotes(count, seed = 7) {
  const random = seededRandom(seed);
  return Array.from({ length: count }, (_, index) =>
    note(`g${index}`, `${randomMarkdown(random)}\n\nSee [[Generated ${(index * 7) % count}]]`, {
      title: `Generated ${index}`,
      parentId: index % 5 ? `g${index - (index % 5)}` : null,
    }),
  );
}

const SETTINGS = {
  themeMode: 'dark',
  sidebarWidth: 300,
  savedSearches: [{ id: 's', name: 'Open', query: 'tag:x' }],
  folderMappings: {},
  futureSetting: { a: 1 },
};

/** A schema 6 vault written exactly as the released app stores it. */
export async function writeV6(notes = fixtureNotes(), config = SETTINGS) {
  await rawPut([
    ...notes.map((value, index) => [`note:${value.id}`, { version: index + 1, value }]),
    ['note:purged', { version: 4, value: null }],
    ['vault:config', { values: config, versions: Object.fromEntries(Object.keys(config).map((key) => [key, 3])) }],
    ['vault:meta', { generation: 'v6', sequence: 9, schemaVersion: 6, lastPersistedAt: '2026-09-03T00:00:00.000Z' }],
  ]);
  return notes;
}

export const model = (db) => ({ notes: [...db.notes.values()].map((entry) => entry.toJSON()), config: { ...db.config } });
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const byId = (records) => new Map(records);

export async function upgraded(notes, config) {
  await writeV6(notes, config);
  const db = await openVault();
  await db.upgradeVault();
  return db;
}

/** Everything the app reads is identical after the upgrade and after a reload. */
export async function upgradeKeepsEverything(notes) {
  await writeV6(notes);
  const db = await openVault();
  const before = model(db);
  const result = await db.upgradeVault();
  const after = model(db);
  const reopened = await openVault();
  const raw = await storage.readCurrentVault();
  const problems = [];
  for (const [id, record] of raw.records)
    if (record.value) problems.push(...(await checkStoredNote(record.value)).map((problem) => `${id}: ${problem}`));
  const archived = (await rawGet(['vault:schema-backup:6:v6']))['vault:schema-backup:6:v6'];
  return {
    result,
    again: await db.upgradeVault(),
    sameModel: same(before, after),
    sameAfterReload: same(before, model(reopened)),
    schema: raw.meta.schemaVersion,
    generationChanged: raw.meta.generation !== 'v6',
    stored: raw.records.filter(([, record]) => record.value).every(([, { value }]) => value.record && !('content' in value)),
    tombstone: byId(raw.records).get('purged'),
    settings: Object.keys(raw.config.values).sort(),
    problems,
    archivedNotes: archived?.records.length,
    archivedIntact: same(
      archived?.records.filter(([, record]) => record.value).map(([, record]) => record.value).sort((a, b) => (a.id < b.id ? -1 : 1)),
      [...(notes ?? fixtureNotes())].sort((a, b) => (a.id < b.id ? -1 : 1)),
    ),
  };
}

/** Editing one block keeps every other block's ID, across reloads and saves. */
export async function editsKeepBlockIds() {
  const db = await upgraded([note('a', 'First\n\nSecond\n\nThird')]);
  const ids = async () =>
    byId((await storage.readCurrentVault()).records)
      .get('a')
      .value.record.blocks.map((block) => [block.text, block.id]);
  const before = await ids();
  await save(db, 'a', 'First\n\nSecond, edited\n\nNew\n\nThird');
  const reopened = await openVault();
  await save(reopened, 'a', 'Third\n\nFirst\n\nSecond, edited\n\nNew');
  return { before, after: await ids(), content: (await openVault()).getNote('a').content };
}

/** The conversion transaction fails partway: nothing changes and it can be retried. */
export async function interruptedUpgrade() {
  await writeV6();
  const db = await openVault();
  const before = await storage.readCurrentVault();
  const put = IDBObjectStore.prototype.put;
  let puts = 0;
  IDBObjectStore.prototype.put = function (...args) {
    puts += 1;
    if (puts === 4) {
      this.transaction.abort();
      throw new DOMException('Simulated interruption', 'AbortError');
    }
    return put.apply(this, args);
  };
  let error = null;
  try {
    await db.upgradeVault();
  } catch (caught) {
    error = String(caught?.message ?? caught);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  const after = await storage.readCurrentVault();
  const leftovers = await rawKeys('vault:schema-backup:');
  await save(db, 'crlf', 'Still editable');
  const editable = byId((await storage.readCurrentVault()).records).get('crlf').value.content;
  await db.upgradeVault();
  return {
    error,
    unchanged: same(before, after),
    leftovers,
    editable,
    schema: db.schemaVersion,
    content: (await openVault()).getNote('crlf').content,
  };
}

/** The conversion commits but the window cannot read it back: the message must not say it stopped. */
export async function unreadableAfterUpgrade() {
  await writeV6([note('a', 'A')]);
  const db = await openVault();
  db.vault.read = async () => {
    throw new Error('Simulated read failure');
  };
  let caught = null;
  await db.upgradeVault().catch((error) => {
    caught = { updated: error.updated, message: error.message };
  });
  const reopened = await openVault();
  return { caught, schema: reopened.schemaVersion, content: reopened.getNote('a').content };
}

/** A note that would not read back exactly stops the whole conversion. */
export async function refusesLossyConversion() {
  // `record` is the one name the stored note needs for itself.
  await writeV6([note('ok', 'Fine'), note('bad', 'Text', { record: 'an unknown field' })]);
  const db = await openVault();
  const before = await storage.readCurrentVault();
  let error = null;
  try {
    await db.upgradeVault();
  } catch (caught) {
    error = { code: caught.code, message: caught.message };
  }
  await save(db, 'ok', 'Still editable');
  return {
    error,
    unchanged: before.meta.schemaVersion === 6 && db.schemaVersion === 6,
    content: (await openVault()).getNote('ok').content,
    leftovers: await rawKeys('vault:schema-backup:'),
  };
}

/** A second window of the same build is open while the first one upgrades. */
export async function secondWindow() {
  await writeV6();
  const first = await openVault();
  const second = await openVault();
  const dirty = await openVault();
  const draft = dirty.getNote('crlf');
  draft.update({ content: 'Draft from another window' });
  await first.upgradeVault();
  const refreshed = await second.refreshCurrentVault();
  await save(second, 'empty', 'Written after refresh');
  const receipt = await dirty.saveNoteWithReceipt(draft).completion;
  const conflicts = await activeConflicts(first);
  const reopened = await openVault();
  const shown = await reopened.previewConflict(conflicts[0].id);
  const copied = await reopened.resolveConflict(shown, 'save-copy');
  return {
    refreshed: refreshed.status,
    changedIds: refreshed.noteIds,
    secondSchema: second.schemaVersion,
    receipt: receipt.status,
    conflicts: conflicts.length,
    draft: shown.notes[0].draft.content,
    current: shown.notes[0].current.content,
    canUseDraft: shown.canUseDraft,
    copy: reopened.getNote(copied.noteIds.at(-1)).content,
    kept: reopened.getNote('crlf').content,
    empty: reopened.getNote('empty').content,
    remaining: (await activeConflicts(reopened)).length,
  };
}

/** Two windows on schema 7 edit the same note; the review flow still works. */
export async function conflictOnRecords(action = 'use-draft') {
  const a = await upgraded([note('a', 'Base\n\nTail'), note('b', 'Other')]);
  const b = await openVault();
  await save(a, 'a', 'Saved in A\n\nTail');
  const receipt = await save(b, 'a', 'Draft in B\n\nTail');
  const [conflict] = await activeConflicts(b);
  const settingRace = async () => {
    a.setConfig({ themeMode: 'light' });
    await a.flush();
    return (await openVault()).config.themeMode;
  };
  const preview = await b.previewConflict(conflict.id);
  await b.resolveConflict(preview, action);
  const reopened = await openVault();
  const resolved = await reopened.vault.readResolved();
  return {
    receipt: receipt.status,
    storedAsRecord: Boolean(conflict.mutation.notes[0].value.record),
    shown: preview.notes[0].draft.content,
    canUseDraft: preview.canUseDraft,
    content: reopened.getNote('a').content,
    tailId: [
      byId((await storage.readCurrentVault()).records).get('a').value.record.blocks.at(-1).id,
      conflict.conflicts[0].current.value.record.blocks.at(-1).id,
    ],
    notes: reopened.notes.size,
    remaining: reopened.conflicts.size,
    archivedDraft: resolved[0].conflict.mutation.notes[0].value.content,
    setting: await settingRace(),
  };
}

/** A window from before per-note storage saves over a schema 7 vault. */
export async function legacySave() {
  await rawPut([
    ['notes', [note('a', 'Original a'), note('b', 'Original b')]],
    ['config', {}],
    ['schemaVersion', 6],
  ]);
  const db = await openVault();
  await db.upgradeVault();
  await save(db, 'b', 'Same text');
  await rawPut([['notes', [note('a', 'Old window edit'), { ...db.getNote('b').toJSON() }]]]);
  const captured = await db.captureLegacyChanges();
  const [conflict] = await activeConflicts(db);
  const preview = await db.previewConflict(conflict.id);
  await db.resolveConflict(preview, 'use-draft');
  const raw = byId((await storage.readCurrentVault()).records).get('a').value;
  return {
    captured: captured.captured,
    draft: preview.notes[0].draft.content,
    applied: (await openVault()).getNote('a').content,
    storedAsRecord: Boolean(raw.record) && !('content' in raw),
  };
}

/** Backup, wipe, restore: zero differences, for either schema on either vault. */
export async function backupRoundTrip({ from, into }) {
  await writeV6([...fixtureNotes(), ...generatedNotes(60)]);
  let db = await openVault();
  if (from === 7) await db.upgradeVault();
  const before = model(db);
  const rawBefore = await storage.readCurrentVault();
  const text = serializeBackup(await createBackup(await db.readCommittedVault()));
  const verified = await verifyBackup(text);
  if (into === 7 && from !== 7) await db.upgradeVault();
  if (into === 6 && from === 7) {
    // The same browser profile on schema 6 again, as on a device that has not upgraded.
    await writeV6([...fixtureNotes(), ...generatedNotes(60)]);
    db = await openVault();
  }
  const rawInto = await storage.readCurrentVault();
  const unchangedPlan = await createRestorePreview(
    { schemaVersion: db.schemaVersion, ...model(db) },
    verified,
  );
  // Change the vault so the restore has real work to do.
  await save(db, 'row', 'Overwritten');
  db.createNote({ id: 'extra', title: 'Extra', content: 'Added later' });
  db.setConfig({ themeMode: 'light' });
  await db.flush();
  const plan = await createRestorePreview({ schemaVersion: db.schemaVersion, ...model(db) }, verified);
  const restored = await db.replaceVault(plan.restoreState);
  const reopened = await openVault();
  const rawAfter = await storage.readCurrentVault();
  const sorted = (state) => ({ ...state, notes: [...state.notes].sort((a, b) => (a.id < b.id ? -1 : 1)) });
  const ids = (raw) =>
    Object.fromEntries(raw.records.flatMap(([id, { value }]) => (value?.record ? [[id, value.record.blocks.map((b) => b.id)]] : [])));
  return {
    backupSchema: verified.schemaVersion,
    unchangedUpdates: unchangedPlan.summary.updateCount,
    unchangedAdds: unchangedPlan.summary.addCount,
    configChanged: unchangedPlan.summary.configChanged ? unchangedPlan.config.fields : [],
    restored,
    schema: reopened.schemaVersion,
    differences: sorted(before).notes.filter((entry, index) => !same(entry, sorted(model(reopened)).notes[index])).length,
    count: reopened.notes.size === before.notes.length,
    sameConfig: Object.entries(before.config).every(([key, value]) => same(reopened.config[key], value)),
    sameBlockIds: from === 7 ? same(ids(rawBefore), ids(rawAfter)) : null,
    // An older backup knows no block IDs; notes the vault still holds keep theirs.
    keptBlockIds:
      into === 7 ? Object.entries(ids(rawInto)).every(([id, list]) => id === 'row' || same(list, ids(rawAfter)[id])) : null,
    plan: plan.schema,
  };
}

/** Typing during the conversion saves onto the converted note. */
export async function typingDuringUpgrade() {
  await writeV6([note('a', 'Before'), note('b', 'B')]);
  const db = await openVault();
  const upgrade = db.vault.upgrade.bind(db.vault);
  let receipt;
  db.vault.upgrade = async (expected) => {
    const typed = db.getNote('a');
    typed.update({ content: 'Typed meanwhile' });
    receipt = db.saveNoteWithReceipt(typed).completion;
    db.setConfig({ themeMode: 'dark', brandNew: 1 });
    db.createNote({ id: 'c', title: 'C', content: 'Created meanwhile' });
    return upgrade(expected);
  };
  await db.upgradeVault();
  await db.flush();
  const reopened = await openVault();
  return {
    receipt: (await receipt).status,
    content: reopened.getNote('a').content,
    created: reopened.getNote('c')?.content,
    settings: [reopened.config.themeMode, reopened.config.brandNew],
    conflicts: reopened.conflicts.size,
    schema: reopened.schemaVersion,
  };
}

/** An unknown newer format is refused and left untouched. */
export async function newerFormats() {
  const db = await upgraded([note('a', 'A')]);
  void db;
  const meta = (await rawGet(['vault:meta']))['vault:meta'];
  const stored = (await rawGet(['note:a']))['note:a'];
  const attempt = async () => {
    try {
      const db = new Database({ storageBackend: storage });
      await db.init({ allowLegacyMigration: true }).catch((error) => db.recoverStartup(error));
      return { message: db.startupError, source: db.startupSource?.vault.records.length, readOnly: db.getPersistenceStatus().readOnly };
    } catch (error) {
      return { message: error.message };
    }
  };
  await rawPut([['vault:meta', { ...meta, schemaVersion: 8 }]]);
  const vault = await attempt();
  await rawPut([
    ['vault:meta', meta],
    ['note:a', { ...stored, value: { ...stored.value, record: { ...stored.value.record, v: 2 } } }],
  ]);
  return { vault, record: await attempt(), untouched: (await rawGet(['note:a']))['note:a'].value.record.v };
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function timeRename(db, id) {
  const target = db.getNote(id);
  target.update({ title: `${target.title} renamed` });
  const start = performance.now();
  await db.saveNoteWithReceipt(target, { captureRevision: false }).completion;
  return performance.now() - start;
}

/** Time single-note saves in a large vault, from submission to durable commit. */
export async function largeVault(count) {
  const notes = generatedNotes(count, 11);
  await writeV6(notes, {});
  const db = await openVault();
  const renameV6Ms = await timeRename(db, 'g1');
  db.getNote('g1').update({ title: 'Generated 1' });
  await db.saveNoteWithReceipt(db.getNote('g1'), { captureRevision: false }).completion;
  const before = JSON.stringify(model(db).notes);
  const started = performance.now();
  await db.upgradeVault();
  const upgradeMs = performance.now() - started;
  const identical = before === JSON.stringify(model(db).notes);
  const saves = [];
  for (let round = 0; round < 40; round++) {
    const id = `g${(round * 37) % count}`;
    const target = db.getNote(id);
    target.update({ content: `${target.content}\n\nEdit ${round}` });
    const start = performance.now();
    const receipt = await db.saveNoteWithReceipt(target, { captureRevision: false }).completion;
    saves.push(performance.now() - start);
    if (receipt.status !== 'committed') throw new Error(`Save ${round} was ${receipt.status}.`);
  }
  const renameMs = await timeRename(db, 'g2');
  const opened = performance.now();
  await openVault();
  return {
    identical,
    renameV6Ms,
    renameMs, upgradeMs, openMs: performance.now() - opened, saveMedianMs: median(saves.slice(5)), saveMaxMs: Math.max(...saves.slice(5)) };
}

/** Backup center and local history, driven through the app's recovery service. */
export async function recoveryOnRecords() {
  const db = await upgraded();
  const files = [];
  const revisions = new RevisionStore(storage);
  const recovery = new RecoveryService({
    db,
    revisionStore: revisions,
    storage,
    download: (text, name) => files.push({ text, name }),
  });
  await recovery.ready;
  await recovery.createLocalSnapshot();
  const original = db.getNote('row').content;
  const blockIds = async () =>
    byId((await storage.readCurrentVault()).records)
      .get('row')
      .value.record.blocks.map((block) => block.id);
  const ids = await blockIds();
  const first = await recovery.downloadBackup({ recordTimestamp: false });
  await save(db, 'row', original.replace('# Heading', '# Changed'));
  await db.flush();
  const [revision] = (await recovery.listRevisions('row')).slice(-1);
  await save(db, 'row', 'Replaced entirely');
  await db.flush();

  const [snapshot] = await recovery.listLocalSnapshots();
  const localPlan = await recovery.previewLocalSnapshot({ snapshotId: snapshot.id });
  await recovery.restoreBackup({ confirmed: true, plan: localPlan, type: 'local', snapshotId: snapshot.id });
  const afterLocal = db.getNote('row').content === original;

  await save(db, 'row', 'Replaced again');
  await db.flush();
  const verified = await recovery.verifyBackup(first.text);
  const plan = await recovery.previewRestore({ verified });
  await recovery.restoreBackup({ confirmed: true, plan, type: 'portable', verified });
  return {
    afterLocal,
    localSchema: localPlan.schema,
    revisionKept: Boolean(revision),
    afterPortable: (await openVault()).getNote('row').content === original,
    sameIds: same(ids, await blockIds()),
    schema: db.schemaVersion,
    files: files.map((file) => file.name.replace(/\d{4}-\d{2}-\d{2}/, 'DATE')),
    updated: plan.notes.updated.map((entry) => [entry.id, entry.fields]),
  };
}

export async function markdownExport() {
  const db = await upgraded([...fixtureNotes(), ...generatedNotes(40)]);
  const raw = await storage.readCurrentVault();
  return raw.records
    .filter(([, record]) => record.value)
    .filter(([id, record]) => readStoredNote(record.value).content !== db.notes.get(id).content).length;
}
