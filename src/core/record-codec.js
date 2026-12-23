// Schema v7 codec: the only place that turns the app's note shape (Markdown in
// `content`) into the stored record and back. The rest of the app keeps its
// Markdown API; storage, backups and later sync see records.
// Contract: docs/architecture/record_model_v7.md.

import { RECORD_SCHEMA_VERSION } from './migrations.js';
import { Note, normalizeAliases } from './note.js';
import { frontmatterAliases } from './note-identity.js';
import { checkRecord, parseRecord, projectRecord, RECORD_VERSION } from './note-record.js';
import { typeFrontmatter, typeRecord } from './property-records.js';
import { readSettings, settingName, storedSettingKey, storeSettings } from './settings-record.js';
import { canonicalJSON } from './vault-transactions.js';

export const isStoredRecord = (value) => Boolean(value?.record && !Object.hasOwn(value, 'content'));

const unsupportedRecord = () => new Error('The saved note uses an unsupported record format.');
const sameList = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** App note -> stored note. `previous` is the stored note this edit started
 * from; it carries block IDs forward. Aliases live in the frontmatter and are
 * stored beside it only while the frontmatter does not say the same thing.
 * @returns {Promise<any>} */
export async function storeNote(note, previous = null) {
  if (note === null || isStoredRecord(note)) return note;
  const { content, aliases = [], ...fields } = note;
  const record = await typeRecord(parseRecord(content, { prev: previous?.record ?? null }));
  const stored = { ...fields, record };
  if (!sameList(aliases, normalizeAliases(frontmatterAliases(record), note.title))) stored.aliases = [...aliases];
  return stored;
}

/** Stored note -> app note. Notes that are still in the v6 shape pass through. */
export function readStoredNote(stored) {
  if (!isStoredRecord(stored)) return stored;
  const { record, aliases, ...fields } = stored;
  if (record.v !== RECORD_VERSION || !Array.isArray(record.blocks)) throw unsupportedRecord();
  return {
    ...fields,
    content: projectRecord(record),
    aliases: aliases ?? normalizeAliases(frontmatterAliases(record), stored.title),
  };
}

/** Everything wrong with a stored note, including a typed reading that no
 * longer matches its frontmatter. An empty list means it is sound. */
export async function checkStoredNote(stored) {
  const problems = checkRecord(stored?.record);
  if (problems.length || !stored.record.front) return problems;
  if (canonicalJSON(await typeFrontmatter(stored.record.front.src)) !== canonicalJSON(stored.record.front))
    problems.push('The typed properties do not match the frontmatter.');
  return problems;
}

/** Schema v6 -> v7 for a whole vault, without touching the input. `previous`
 * maps note IDs to stored v7 notes, so restoring an older backup keeps the
 * block IDs of notes that still exist. The result is proved before it is
 * returned: every note must read back exactly, or nothing migrates. */
export async function migrateToRecords({ notes = [], config = {} }, { previous = new Map() } = {}) {
  const stored = [];
  let breath = Date.now();
  for (const note of notes) {
    // A large vault converts over several frames, so the window stays responsive.
    if (Date.now() - breath > 40) {
      await new Promise((resolve) => setTimeout(resolve));
      breath = Date.now();
    }
    const next = await storeNote(note, previous.get(note.id) ?? null);
    const back = readStoredNote(next);
    if (canonicalJSON({ aliases: [], ...note }) !== canonicalJSON(back))
      throw Object.assign(new Error(`“${note.title}” could not be converted without a difference.`), {
        code: 'lossy_migration',
        noteId: note.id,
      });
    stored.push(next);
  }
  const settings = storeSettings(config);
  if (canonicalJSON(readSettings(settings)) !== canonicalJSON(config))
    throw Object.assign(new Error('The settings could not be converted without a difference.'), {
      code: 'lossy_migration',
    });
  return { notes: stored, config: settings, schemaVersion: RECORD_SCHEMA_VERSION };
}

export { readSettings };

/** Stored note -> the exact object the app would build for it. */
export const openNote = (stored) => (isStoredRecord(stored) ? Note.fromJSON(readStoredNote(stored)).toJSON() : stored);

const openRecord = (record) => (record?.value ? { ...record, value: openNote(record.value) } : record);
const openWrites = (mutation) => ({
  ...mutation,
  ...(mutation.notes ? { notes: mutation.notes.map((write) => ({ ...write, value: openNote(write.value) })) } : {}),
  ...(mutation.config ? { config: mutation.config.map((write) => ({ ...write, key: settingName(write.key) })) } : {}),
});

/** A stored conflict as the app reviews it. Drafts can predate the upgrade. */
export function openConflict(conflict) {
  return {
    ...conflict,
    mutation: openWrites(conflict.mutation),
    conflicts: conflict.conflicts.map((entry) => {
      if (entry.kind === 'note') return { ...entry, current: openRecord(entry.current) };
      return entry.kind === 'config' ? { ...entry, key: settingName(entry.key) } : entry;
    }),
  };
}

/** An archived resolution, for the recovery export. */
export function openResolved(entry) {
  return {
    ...entry,
    conflict: openConflict(entry.conflict),
    before: {
      notes: entry.before.notes.map(([id, record]) => [id, openRecord(record)]),
      config: entry.before.config.map(([key, value]) => [settingName(key), value]),
    },
  };
}

/** A whole stored vault in the app's shape. `meta` keeps the stored schema. */
export function openSnapshot(snapshot) {
  const { values, versions, ...config } = snapshot.config ?? {};
  return {
    ...snapshot,
    // Versions of the unscoped v6 names stay in storage; only scoped ones are current.
    config: snapshot.config && {
      ...config,
      values: readSettings(values),
      versions: readSettings(
        Object.fromEntries(Object.entries(versions ?? {}).filter(([key]) => key !== settingName(key))),
      ),
    },
    records: snapshot.records.map(([id, record]) => {
      // A vault marked schema 7 holds records only. Anything else is damage, and
      // opening it would let the next save hide that. (Review drafts can be older.)
      if (record?.value && !isStoredRecord(record.value)) throw unsupportedRecord();
      return [id, openRecord(record)];
    }),
    conflicts: snapshot.conflicts.map(openConflict),
  };
}

const storedNotes = (records) =>
  new Map(records.filter(([, record]) => record?.value).map(([id, { value }]) => [id, value]));

/** App-shaped mutation -> stored mutation. The stored notes it starts from are
 * read back so blocks keep their IDs; a note that changed in the meantime fails
 * the version check inside the commit, as it does without records. */
export async function storeMutation(mutation, storage) {
  const { replacement, resolution } = mutation;
  if (replacement) {
    if (replacement.schemaVersion === RECORD_SCHEMA_VERSION) return mutation;
    const { records } = await storage.readCurrentVault();
    return { ...mutation, replacement: await migrateToRecords(replacement, { previous: storedNotes(records) }) };
  }
  const writes = mutation.notes ?? [];
  const previous = storedNotes(await storage.readCurrentNotes(writes.map((write) => write.id)));
  const stored = { ...mutation };
  let drafts = new Map();
  if (resolution) {
    const conflict = (await storage.readCurrentVault()).conflicts.find((entry) => entry.id === resolution.id);
    // The reviewed comparison was app-shaped. Name the stored conflict only when
    // it still opens to exactly what was reviewed; otherwise the commit is stale.
    if (conflict && JSON.stringify(openConflict(conflict)) === resolution.fingerprint) {
      stored.resolution = { ...resolution, fingerprint: JSON.stringify(conflict) };
      if (resolution.action === 'use-draft')
        drafts = new Map(conflict.mutation.notes?.map((write) => [write.id, write.value]));
    }
  }
  if (mutation.notes)
    stored.notes = await Promise.all(
      writes.map(async (write) => {
        const value = drafts.has(write.id) ? drafts.get(write.id) : write.value;
        const next = await storeNote(value, previous.get(write.id) ?? null);
        // An applied draft must match the reviewed bytes, so its record travels beside it.
        return next === value || !drafts.has(write.id) ? { ...write, value: next } : { ...write, value, stored: next };
      }),
    );
  if (mutation.config) stored.config = mutation.config.map((write) => ({ ...write, key: storedSettingKey(write.key) }));
  return stored;
}
