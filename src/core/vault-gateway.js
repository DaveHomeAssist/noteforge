// Between the app and stored vaults. A vault says which schema it holds in its
// activation marker: schema 6 stores the app's own note shape, schema 7 stores
// records. This gateway reads the marker and translates, so everything above it
// sees one note shape and everything below it sees exactly what is stored.
// The record codec loads only for a vault that needs it.
// Contract: docs/architecture/record_model_v7.md.

import { RECORD_SCHEMA_VERSION } from './migrations.js';

const loadCodec = () => import('./record-codec.js');
const holdsRecords = (meta) => meta?.schemaVersion === RECORD_SCHEMA_VERSION;

export class VaultGateway {
  /** @param {() => any} storage the current storage backend, read on every call */
  constructor(storage) {
    this.storage = storage;
  }

  /** One consistent snapshot in the app's shape; `meta` still names the stored schema. */
  async read() {
    const snapshot = await this.storage().readCurrentVault();
    if (!holdsRecords(snapshot?.meta)) return snapshot;
    try {
      return (await loadCodec()).openSnapshot(snapshot);
    } catch (error) {
      // The recovery screen can still export exactly what is stored.
      const recoverySource = { format: 'noteforge-recovery-source', version: 1, backend: 'indexeddb', vault: snapshot };
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { recoverySource });
    }
  }

  /** Stored notes and settings (a schema 7 backup) in the app's shape. */
  async open({ notes, config }) {
    const { openNote, readSettings } = await loadCodec();
    return { notes: notes.map(openNote), config: readSettings(config) };
  }

  /** Commit an app-shaped mutation to the vault that `meta` describes. */
  async commit(mutation, meta) {
    const records = holdsRecords(meta);
    const stored = records ? await (await loadCodec()).storeMutation(mutation, this.storage()) : mutation;
    const result = await this.storage().commitCurrentVault(stored);
    // Another window can have upgraded the vault since `meta` was read.
    return result.conflict && (records || holdsRecords(result.meta))
      ? { ...result, conflict: (await loadCodec()).openConflict(result.conflict) }
      : result;
  }

  /** Keep saves made by legacy windows for review, compared in the app's shape. */
  async captureLegacy(normalize, meta) {
    if (!holdsRecords(meta)) return this.storage().captureLegacyChanges(normalize);
    const { openConflict, openNote } = await loadCodec();
    const result = await this.storage().captureLegacyChanges(normalize, openNote);
    return { ...result, conflicts: result.conflicts.map(openConflict) };
  }

  /** Resolved conflicts for a recovery export. */
  async readResolved() {
    const archived = await this.storage().readResolvedConflicts();
    return archived.length ? archived.map((await loadCodec()).openResolved) : archived;
  }

  /** Convert a schema 6 vault to records in one transaction, only if it still is
   * exactly the vault that was read. Every note is proved to read back first.
   * @returns {Promise<{status:'committed'|'stale'|'current', meta?:any}>} */
  async upgrade(expected) {
    const snapshot = await this.storage().readCurrentVault();
    if (holdsRecords(snapshot?.meta)) return { status: 'current' };
    if (snapshot?.meta?.generation !== expected.generation || snapshot.meta.sequence !== expected.sequence)
      return { status: 'stale' };
    const { migrateToRecords } = await loadCodec();
    const migrated = await migrateToRecords({
      notes: snapshot.records.flatMap(([, record]) => (record.value ? [record.value] : [])),
      config: snapshot.config.values,
    });
    return this.storage().migrateCurrentVault(snapshot.meta, migrated);
  }
}
