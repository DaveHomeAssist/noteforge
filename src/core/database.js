import { stalePlan } from './stale-plan.js';
// In-memory note store backed by an async, versioned persistence layer, with a
// tiny pub/sub so UI components can react to changes instead of manually
// calling refresh().
//
// Reads are synchronous off the in-memory Map (snappy UI); writes are persisted
// through a coalescing, serialized queue so keystroke-rate saves never race or
// block the editor. Derived data (tag counts, wikilink graph, backlinks) is
// computed on read from note content — never stored — so it can't drift.
//
// Soft-delete: deleteNote() moves a note to the Trash (sets deletedAt); it stays
// persisted (so it survives reload) but is excluded from every "live" query.

import { Note, normalizeAliases } from './note.js';
import { activeIdentityKeys } from './note-identity.js';
import { validateLegacyVault } from './vault-source.js';
import { storage } from './storage.js';
import { canonicalJSON } from './vault-transactions.js';
import { runMigrations, CURRENT_SCHEMA_VERSION, RECORD_SCHEMA_VERSION } from './migrations.js';
import { VaultGateway } from './vault-gateway.js';
import { isDescendant, ancestorChain } from '../utils/tree.js';
import { normalizeTitle } from '../utils/helpers.js';

const NOTES_KEY = 'notes';
const CONFIG_KEY = 'config';
const SCHEMA_KEY = 'schemaVersion';
const PERSISTENCE_KEY = 'persistenceStatus';

function jsonEquivalent(left, right) {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonEquivalent(value, right[index]))
    );
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && jsonEquivalent(left[key], right[key]))
  );
}

/** A legacy note as this build stores it: migrated from its source schema,
 * with Markdown, YAML and unknown fields intact. Unusable entries stay archived. */
function normalizeLegacyNote(raw, schemaVersion) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.content !== 'string')
    return null;
  const { data } = runMigrations({ notes: [structuredClone(raw)], config: {} }, schemaVersion);
  return Note.fromJSON(data.notes[0]).toJSON();
}

/** Fallback notes that differ from the IndexedDB view a legacy client loaded.
 * A legacy window acknowledged each one, so activation keeps it for review. */
function divergentFallbackNotes(indexedNotes, local) {
  let fallback;
  let fromVersion;
  try {
    fallback = JSON.parse(local.notes);
    fromVersion = JSON.parse(local.schemaVersion);
  } catch {
    // Undecodable fallback bytes stay in the legacy archive.
  }
  if (!Array.isArray(fallback)) return [];
  const indexed = new Map(
    (Array.isArray(indexedNotes) ? indexedNotes : []).map((note) => [note?.id, canonicalJSON(note)]),
  );
  return fallback.flatMap((raw) => {
    const value = normalizeLegacyNote(raw, fromVersion);
    if (!value || indexed.get(raw.id) === canonicalJSON(raw)) return [];
    return [{ id: raw.id, value, raw, backend: 'localstorage', kind: indexed.has(raw.id) ? 'edit' : 'new' }];
  });
}

// One submission has one terminal result. A failed receipt is never rewritten
// into a later retry's success, and a coalesced draft is not a committed draft.
// A submission that opts in with `contains` may instead settle with the later
// write that superseded it, but only when that write still contains its change.
function noteWriteReceipt(id, entry, contains = null) {
  let resolve;
  let settled = false;
  const completion = new Promise((done) => {
    resolve = done;
  });
  return {
    completion,
    contains,
    finish(status, source = entry) {
      if (settled) return;
      settled = true;
      resolve({
        status,
        noteId: id,
        generation: source.generation,
        version: status === 'committed' ? source.expected + 1 : null,
        note: structuredClone(source.value),
        ...(status === 'conflict' ? { conflictId: source.conflictId } : {}),
      });
    },
  };
}

function settleInherited(entry, status) {
  for (const receipt of entry.inherited ?? [])
    receipt.finish(status === 'committed' && !receipt.contains(entry.value) ? 'superseded' : status, entry);
}

export class Database {
  constructor({ storageBackend = storage, onNotesPersisted = null, onNotesPurged = null } = {}) {
    this.storage = storageBackend;
    this.vault = new VaultGateway(() => this.storage); // reads and writes either stored schema
    this.notes = new Map(); // id -> Note (both live and trashed)
    // Default config is available synchronously; init() overlays the stored one.
    // No `theme` default here — a fresh install must fall through to the settings
    // default (themeMode: 'light', WEB-1); a legacy stored `theme` still wins for upgrades.
    this.config = { showGraph: false };
    this.listeners = new Set();
    this.persistenceListeners = new Set();
    this.ready = false;
    this._writeQueue = new Map(); // key -> latest value (coalesced)
    this._draining = null; // the single in-flight drain promise, or null
    this._vaultReplacing = false;
    this._historyTasks = new Set(); // optional post-commit revision captures
    this._pendingHistoryCaptures = [];
    this._pendingHistoryPurges = new Set();
    this.lastPersistedAt = null;
    this.lastRevisionAt = null;
    this._identitySignatures = new Map();
    this._titleIndex = new Map();
    this._aliasIndex = new Map();
    this._knowledgeIndex = null;
    this._knowledgeReady = null;
    this.onPersistError = null; // optional (key) => void hook for the UI
    this.onNotesPersisted = onNotesPersisted; // optional async ({ note, reason }[]) => void
    this.onNotesPurged = onNotesPurged; // optional async (noteIds[]) => void
    this.onHistoryError = null; // optional (error) => void hook for degraded recovery
    this.onFlushDrafts = null; // synchronous app-owned flush of all mounted editor drafts
    this._vaultMeta = null;
    this._noteVersions = new Map();
    this._configVersions = {};
    this._savedNotes = new Map();
    this._savedConfig = {};
    this._mutationRevision = 0;
    this.conflicts = new Map();
    this.onConflict = null;
    this._readOnly = false;
    this.upgradeRequired = false;
    this.upgradedLegacyVault = false; // this window activated a vault an older build had saved
    this.legacySnapshot = null;
    this.startupSource = null;
    this.startupError = null;
  }

  // --- events -------------------------------------------------------------

  /** Subscribe to store changes. Returns an unsubscribe function. */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #emit(noteIds = null, external = false) {
    for (const fn of this.listeners) fn(this, noteIds, external);
    this.#emitPersistence(noteIds);
  }

  /** Observe save-state changes without rebuilding note views or stealing focus. */
  subscribePersistence(fn) {
    this.persistenceListeners.add(fn);
    return () => this.persistenceListeners.delete(fn);
  }

  #emitPersistence(noteIds = null) {
    for (const fn of this.persistenceListeners) {
      try {
        fn(this, noteIds);
      } catch {
        /* Observers cannot change a storage outcome. */
      }
    }
  }

  // --- lifecycle / persistence -------------------------------------------

  /**
   * Load and migrate persisted state into memory. Call once at startup and
   * await it before rendering. Safe to call again to reload.
   */
  async init({ allowLegacyMigration = false } = {}) {
    let legacySnapshot = null;
    if (typeof this.storage.readCurrentVault === 'function') {
      let snapshot = await this.vault.read();
      if (snapshot) {
        this.startupSource = { format: 'noteforge-recovery-source', version: 1, backend: 'indexeddb', vault: snapshot };
        if (!snapshot.meta && (snapshot.records.length || snapshot.conflicts.length || snapshot.config))
          throw new Error('The saved vault has records without a valid activation marker.');
      }
      if (!snapshot?.meta && typeof this.storage.readLegacyVault === 'function') {
        this.startupSource = null; // An empty current store does not prove the legacy source was readable.
        legacySnapshot = await this.storage.readLegacyVault();
        this.legacySnapshot = structuredClone(legacySnapshot);
        this.startupSource = this.legacySnapshot;
        validateLegacyVault(legacySnapshot);
      }
      if (snapshot && !snapshot.meta) {
        try {
          // A legacy window can save while activation is prepared. Re-read and
          // retry a bounded number of times; never activate from stale sources.
          for (let attempt = 0; ; attempt++) {
            const plan = this.#activationPlan(
              legacySnapshot ?? (await this.storage.readLegacyVault()),
              typeof this.storage.readLegacyLocal === 'function',
            );
            const initialized = await this.storage.initializeCurrentVault(plan, { allowLegacyMigration });
            this.upgradedLegacyVault =
              initialized.status === 'committed' &&
              (Object.keys(plan.indexedDB).length > 0 ||
                Object.values(plan.localStorage ?? {}).some((raw) => raw !== null));
            if (initialized.status !== 'stale') break;
            if (attempt === 2) throw new Error('The vault changed during upgrade. Reopen and review it again.');
            legacySnapshot = await this.storage.readLegacyVault();
            this.legacySnapshot = structuredClone(legacySnapshot);
            this.startupSource = this.legacySnapshot;
            validateLegacyVault(legacySnapshot);
          }
        } catch (error) {
          if (error.name !== 'VaultUpgradeRequired') throw error;
          // Until the old-client activation barrier is verified, expose the
          // legacy vault for recovery without acknowledging any unsafe writes.
          this.upgradeRequired = true;
        }
        snapshot = await this.vault.read();
      }
      snapshot = await this.#migrateVaultSchema(snapshot);
      if (snapshot?.meta) {
        this.#adoptVault(snapshot);
        this.startupSource = null;
        // Saves an older window made since this vault was last open become
        // review items before anything renders. The legacy sources are only
        // read, so a failed capture loses nothing and is retried later.
        await this.captureLegacyChanges().catch((error) => console.warn('[database] legacy capture deferred:', error));
        this.ready = true;
        this.#emit();
        return this;
      }
      // Read the legacy fallback for recovery, but never acknowledge unsafe
      // fallback writes. The existing failure UI retains drafts for export.
      this._readOnly = true;
    }
    const storedVersion = legacySnapshot
      ? legacySnapshot.schemaVersion
      : await this.storage.load(SCHEMA_KEY, undefined);
    const rawNotes = legacySnapshot ? legacySnapshot.notes : await this.storage.load(NOTES_KEY, []);
    const rawConfig = legacySnapshot ? legacySnapshot.config : await this.storage.load(CONFIG_KEY, {});
    const storedPersistence = legacySnapshot
      ? legacySnapshot.persistenceStatus
      : await this.storage.load(PERSISTENCE_KEY, {});

    const { data, version, migrated } = runMigrations(
      { notes: Array.isArray(rawNotes) ? rawNotes : [], config: rawConfig || {} },
      storedVersion,
    );

    this.notes.clear();
    for (const nd of data.notes || []) {
      const note = Note.fromJSON(nd);
      this.notes.set(note.id, note);
    }
    this.config = { showGraph: false, ...(data.config || {}) };
    this.lastPersistedAt =
      typeof storedPersistence?.lastPersistedAt === 'string' &&
      Number.isFinite(Date.parse(storedPersistence.lastPersistedAt))
        ? storedPersistence.lastPersistedAt
        : null;
    this.#rebuildResolutionIndexes();

    // Persist the upgrade exactly once (and stamp the version), avoiding a
    // needless write for users already on the current schema.
    if (!this._readOnly && (migrated || storedVersion !== version)) {
      this.#persist();
      this.#queueWrite(CONFIG_KEY, this.config);
      this.#queueWrite(SCHEMA_KEY, version);
    }

    this.ready = true;
    this.#emit();
    return this;
  }

  /** Everything activation writes, prepared before its transaction. */
  #activationPlan(source, checkLocal) {
    const legacy = { notes: source.notes ?? [], config: source.config ?? {}, schemaVersion: source.schemaVersion ?? 0 };
    const { data, version } = runMigrations(structuredClone(legacy), legacy.schemaVersion);
    const indexed = source.sources?.indexedDB ?? {};
    const rawLocal = source.sources?.localStorage ?? null;
    const local =
      checkLocal && rawLocal
        ? Object.fromEntries(
            ['notes', 'config', 'schemaVersion'].map((key) => [key, rawLocal[`my-notes-app:${key}`] ?? null]),
          )
        : null;
    return {
      timestamp: new Date().toISOString(),
      indexedDB: Object.fromEntries(
        ['notes', 'config', 'schemaVersion']
          .filter((key) => Object.hasOwn(indexed, key))
          .map((key) => [key, indexed[key]]),
      ),
      localStorage: local,
      backup: {
        format: 'noteforge-legacy-backup',
        version: 2,
        indexedDB: indexed,
        localStorage: rawLocal,
        effective: legacy,
      },
      migrated: {
        notes: data.notes.map((note) => Note.fromJSON(note).toJSON()),
        config: data.config,
        schemaVersion: version,
      },
      reviews: Object.hasOwn(indexed, 'notes') && local ? divergentFallbackNotes(indexed.notes, local) : [],
    };
  }

  /** Bring an activated vault from an older schema forward before adopting it. */
  async #migrateVaultSchema(snapshot) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const meta = snapshot?.meta;
      if (
        !meta ||
        typeof this.storage.migrateCurrentVault !== 'function' ||
        !Number.isInteger(meta.schemaVersion) ||
        meta.schemaVersion < 0 ||
        meta.schemaVersion >= CURRENT_SCHEMA_VERSION ||
        !snapshot.config?.values
      )
        return snapshot;
      const notes = snapshot.records.filter(([, record]) => record.value).map(([, record]) => record.value);
      const { data, version } = runMigrations(
        { notes: structuredClone(notes), config: structuredClone(snapshot.config.values) },
        meta.schemaVersion,
      );
      await this.storage.migrateCurrentVault(meta, {
        notes: data.notes.map((note) => Note.fromJSON(note).toJSON()),
        config: data.config,
        schemaVersion: version,
      });
      snapshot = await this.vault.read();
    }
    throw new Error('The saved vault changed while its format was upgraded. Reopen to try again.');
  }

  /** Only a failed first load may become a recovery reader; refresh never discards a live model. */
  recoverStartup(error) {
    if (this.ready) throw error;
    this._readOnly = true;
    this.startupError = error?.message || 'The saved vault could not be read safely.';
    if (error?.recoverySource) this.startupSource = structuredClone(error.recoverySource);
    this.notes.clear();
    this.config = { showGraph: false };
    this._vaultMeta = null;
    this.ready = true;
  }

  #rawNotes() {
    return Array.from(this.notes.values());
  }

  #adoptVault(snapshot) {
    if (Number.isInteger(snapshot.meta?.schemaVersion) && snapshot.meta.schemaVersion > RECORD_SCHEMA_VERSION)
      throw new Error('The saved vault uses a newer, unsupported format. Use the newer NoteForge or export it first.');
    if (
      ![CURRENT_SCHEMA_VERSION, RECORD_SCHEMA_VERSION].includes(snapshot.meta?.schemaVersion) ||
      typeof snapshot.meta.generation !== 'string' ||
      !snapshot.meta.generation ||
      !Number.isSafeInteger(snapshot.meta.sequence) ||
      snapshot.meta.sequence < 0 ||
      [snapshot.config?.values, snapshot.config?.versions].some(
        (value) => !value || typeof value !== 'object' || Array.isArray(value),
      )
    )
      throw new Error('The saved vault format is unsupported or invalid.');
    // Prepare the entire replacement before touching the current model. A bad
    // record must not turn a failed refresh into a partially emptied window.
    const records = snapshot.records.map(([id, record]) => {
      if (typeof id !== 'string' || !id || !Number.isSafeInteger(record.version) || record.version < 1)
        throw new Error('Invalid saved note version.');
      const note = record.value === null ? null : Note.fromJSON(record.value);
      if (note && note.id !== id) throw new Error('Invalid saved note identity.');
      if (note && (typeof note.title !== 'string' || typeof note.content !== 'string'))
        throw new Error('Invalid saved note source.');
      return { id, version: record.version, note };
    });
    if (new Set(records.map(({ id }) => id)).size !== records.length) throw new Error('Duplicate saved note identity.');
    const conflicts = new Map(snapshot.conflicts.map((conflict) => [conflict.id, conflict]));
    const config = { showGraph: false, ...snapshot.config.values };
    const savedConfig = structuredClone(config);
    const savedNotes = new Map(
      records.filter(({ note }) => note).map(({ id, note }) => [id, JSON.stringify(note.toJSON())]),
    );
    this._vaultMeta = snapshot.meta;
    this.notes.clear();
    this._noteVersions.clear();
    for (const { id, version, note } of records) {
      this._noteVersions.set(id, version);
      if (note) this.notes.set(id, note);
    }
    this.config = config;
    this._savedNotes = savedNotes;
    this._savedConfig = savedConfig;
    this._configVersions = snapshot.config.versions;
    this.lastPersistedAt = snapshot.persistence?.lastPersistedAt ?? snapshot.meta.lastPersistedAt ?? null;
    this.conflicts = conflicts;
    this.#rebuildLinkState();
  }

  /** The complete local planning state, captured before asynchronous preparation. */
  captureMutationToken() {
    return {
      generation: this._vaultMeta?.generation,
      sequence: this._vaultMeta?.sequence,
      localRevision: this._mutationRevision,
    };
  }

  #assertMutationToken(token) {
    const current = this.captureMutationToken();
    // Acknowledging this window's pending writes can advance the sequence
    // without changing the previewed local state. External refreshes must
    // advance localRevision; unseen external writes fail the transaction check.
    if (current.generation !== token.generation || current.localRevision !== token.localRevision) {
      throw stalePlan('Notes changed after this preview. Review an updated plan before applying it.');
    }
  }

  #persist(captures = [], purgedIds = [], changedIds = null, allowIdentityConflicts = false, contains = null) {
    this._mutationRevision++;
    if (this._vaultMeta) {
      let completion;
      for (const id of changedIds ?? [...new Set([...this.notes.keys(), ...purgedIds])]) {
        const value = this.notes.get(id)?.toJSON() ?? null;
        completion = this.#queueWrite(
          `note:${id}`,
          value,
          null,
          {
            captures: captures.filter((capture) => capture.note.id === id),
            purgedIds: purgedIds.includes(id) ? [id] : [],
          },
          allowIdentityConflicts,
          contains,
        );
      }
      return completion;
    }
    // Persist the full set (live + trashed) so the Trash survives reload.
    this.#queueWrite(
      NOTES_KEY,
      this.#rawNotes().map((n) => n.toJSON()),
      null,
      { captures, purgedIds },
    );
  }

  #queueWrite(key, value, afterPersist = null, noteCommit = null, allowIdentityConflicts = false, contains = null) {
    // Keep the callback with the exact snapshot it describes. If another write
    // arrives while this one is in flight, the newer entry remains queued and
    // receives its own post-commit callback.
    let mergedCommit = noteCommit;
    const previous = this._writeQueue.get(key);
    if ((key === NOTES_KEY || key.startsWith('note:')) && noteCommit) {
      // Carry metadata even from an in-flight entry. If that write succeeds,
      // revision capture and purge cleanup are idempotent; if it fails, the
      // successor is the only durable commit that can safely run the work.
      const pending = previous?.noteCommit || null;
      const liveIds = new Set(key === NOTES_KEY ? value.map((note) => note.id) : value ? [value.id] : []);
      const capturesById = new Map();
      for (const capture of [...(pending?.captures || []), ...(noteCommit.captures || [])]) {
        if (liveIds.has(capture.note?.id)) capturesById.set(capture.note.id, capture);
      }
      const purgedIds = [...new Set([...(pending?.purgedIds || []), ...(noteCommit.purgedIds || [])])].filter(
        (id) => !liveIds.has(id),
      );
      mergedCommit = { captures: [...capturesById.values()], purgedIds };
    }
    const expected = previous?.expected ?? (key.startsWith('note:') ? (this._noteVersions.get(key.slice(5)) ?? 0) : 0);
    const entry = {
      value: structuredClone(value),
      allowIdentityConflicts:
        allowIdentityConflicts ||
        Boolean(
          previous?.allowIdentityConflicts &&
            JSON.stringify(activeIdentityKeys(previous.value)) === JSON.stringify(activeIdentityKeys(value)),
        ),
      expected,
      generation: previous?.generation ?? this._vaultMeta?.generation,
      afterPersist,
      noteCommit: structuredClone(mergedCommit),
      inFlight: false,
      conflictId: previous?.conflictId,
      outcome: null,
      receipt: null,
      inherited: [],
    };
    if (key.startsWith('note:')) entry.receipt = noteWriteReceipt(key.slice(5), entry, contains);
    if (previous && !previous.inFlight) {
      for (const receipt of [...previous.inherited, previous.receipt].filter(Boolean)) {
        if (receipt.contains) entry.inherited.push(receipt);
        else receipt.finish('superseded');
      }
    }
    this._writeQueue.set(key, entry); // latest queued snapshot wins
    this.#emitPersistence(key.startsWith('note:') ? [key.slice(5)] : []);
    if (!this._vaultReplacing) void this.#flushWrites();
    return entry.receipt?.completion;
  }

  #flushWrites() {
    // A single shared drain: concurrent callers (incl. flush()) get the SAME
    // in-flight promise, so awaiting it actually waits for pending writes to
    // commit instead of returning early while a write is still in flight.
    if (this._draining) return this._draining;
    if (this._vaultReplacing) return null;
    if (![...this._writeQueue.values()].some((entry) => entry.outcome !== 'conflict')) return null;
    const failedEntries = new Map();
    let draining;
    // Start on the next microtask so `this._draining` is assigned before even
    // an empty/synchronous path can settle and run its finalizer.
    draining = Promise.resolve()
      .then(async () => {
        while (this._writeQueue.size) {
          // A conflicted draft waits for review or a new submission. Retrying it
          // here would rewrite the durable conflict under an open comparison.
          const next = [...this._writeQueue.entries()].find(
            ([key, entry]) => failedEntries.get(key) !== entry && entry.outcome !== 'conflict',
          );
          if (!next) break;
          const [key, entry] = next;
          entry.inFlight = true;
          entry.outcome = null;
          this.#emitPersistence(key.startsWith('note:') ? [key.slice(5)] : []);
          let okSave = false;
          try {
            okSave = this._readOnly
              ? false
              : this._vaultMeta
                ? await this.#writeVersioned(key, entry)
                : await this.storage.save(key, entry.value);
          } catch (error) {
            console.error(`[database] storage threw while persisting "${key}":`, error);
          }
          if (okSave) {
            if (key === NOTES_KEY) {
              this.lastPersistedAt = new Date().toISOString();
              this.#queueWrite(PERSISTENCE_KEY, { lastPersistedAt: this.lastPersistedAt });
            }
            // Delete only if a newer snapshot for this key wasn't queued while
            // we awaited — otherwise loop again and persist the newer value.
            if (this._writeQueue.get(key) === entry) this._writeQueue.delete(key);
            entry.receipt?.finish('committed');
            settleInherited(entry, 'committed');
            this.#emitPersistence(key.startsWith('note:') ? [key.slice(5)] : []);
            entry.afterPersist?.();
            if (entry.noteCommit) {
              if (entry.noteCommit.captures.length) this.#capturePersistedNotes(entry.noteCommit.captures);
              if (entry.noteCommit.purgedIds.length) this.#removePurgedHistory(entry.noteCommit.purgedIds);
            }
          } else {
            // Persist failed on every backend (e.g. IndexedDB error AND
            // localStorage over quota). Never silently drop it: keep the
            // snapshot queued, surface the failure, and stop this drain to
            // avoid a hot spin. The in-memory Map is still the source of truth
            // for the session, and the next save (or flush) retries.
            entry.inFlight = false;
            entry.outcome ||= this._readOnly ? 'unavailable' : 'failed';
            entry.receipt?.finish(entry.outcome);
            settleInherited(entry, entry.outcome);
            this.#emitPersistence(key.startsWith('note:') ? [key.slice(5)] : []);
            this.#reportPersistError(key);
            failedEntries.set(key, entry);
          }
        }
      })
      .finally(() => {
        if (this._draining === draining) this._draining = null;
        // A write can be queued after the loop observes an empty Map but before
        // this promise settles. Hand it to a successor drain so it cannot remain
        // stranded until an unrelated future edit. Do not hot-retry a failure.
        if (
          [...this._writeQueue].some(([key, entry]) => failedEntries.get(key) !== entry && entry.outcome !== 'conflict')
        )
          void this.#flushWrites();
      });
    this._draining = draining;
    return draining;
  }

  #capturePersistedNotes(captures) {
    if (typeof this.onNotesPersisted !== 'function') {
      this._pendingHistoryCaptures.push(...captures);
      return;
    }
    // History is optional and runs after the authoritative note snapshot has
    // committed. It never holds up a newer current-note write.
    const task = Promise.resolve()
      .then(() => this.onNotesPersisted(captures))
      .then(() => {
        this.lastRevisionAt = new Date().toISOString();
      })
      .catch((err) => {
        console.warn('[database] note persisted, but revision capture failed:', err);
        try {
          this.onHistoryError?.(err);
        } catch {
          /* ignore hook errors */
        }
      })
      .finally(() => this._historyTasks.delete(task));
    this._historyTasks.add(task);
  }

  async #writeVersioned(key, entry) {
    const timestamp = new Date().toISOString();
    const mutation = {
      generation: entry.generation,
      timestamp,
      conflictId: entry.conflictId ?? crypto.randomUUID(),
      notes: [],
      config: [],
    };
    entry.conflictId = mutation.conflictId;
    if (key.startsWith('note:'))
      mutation.notes.push({
        id: key.slice(5),
        expected: entry.expected,
        value: entry.value,
        ...(entry.allowIdentityConflicts ? { allowIdentityConflicts: true } : {}),
      });
    else if (key === CONFIG_KEY) mutation.config = entry.value;
    else return this.storage.save(key, entry.value);
    const result = await this.vault.commit(mutation, this._vaultMeta);
    if (result.status !== 'committed') {
      entry.outcome = 'conflict';
      this.conflicts.set(result.conflict.id, result.conflict);
      try {
        this.onConflict?.(result.conflict);
      } catch {
        /* UI hooks cannot change a persistence outcome. */
      }
      return false;
    }
    if (result.meta.sequence === this._vaultMeta.sequence + 1) this._vaultMeta = result.meta;
    for (const write of mutation.notes) {
      this._noteVersions.set(write.id, write.expected + 1);
      if (write.value) this._savedNotes.set(write.id, JSON.stringify(write.value));
      else this._savedNotes.delete(write.id);
      const queued = this._writeQueue.get(key);
      if (queued !== entry && queued?.expected === write.expected) queued.expected = write.expected + 1;
    }
    for (const write of mutation.config) {
      if (write.remove) delete this._savedConfig[write.key];
      else this._savedConfig = { ...this._savedConfig, [write.key]: structuredClone(write.value) };
      Object.defineProperty(this._configVersions, write.key, {
        value: write.expected + 1,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const queued = this._writeQueue.get(CONFIG_KEY);
      if (queued !== entry) {
        const successor = queued?.value.find((item) => item.key === write.key);
        if (successor?.expected === write.expected) successor.expected = write.expected + 1;
      }
    }
    this.lastPersistedAt = timestamp;
    return true;
  }

  #removePurgedHistory(noteIds) {
    if (typeof this.onNotesPurged !== 'function') {
      for (const id of noteIds) this._pendingHistoryPurges.add(id);
      this._pendingHistoryCaptures = this._pendingHistoryCaptures.filter(
        (capture) => !this._pendingHistoryPurges.has(capture.note?.id),
      );
      return;
    }
    const task = Promise.resolve()
      .then(() => this.onNotesPurged([...noteIds]))
      .catch((err) => {
        console.warn('[database] note purge persisted, but revision cleanup failed:', err);
        try {
          this.onHistoryError?.(err);
        } catch {
          /* ignore hook errors */
        }
      })
      .finally(() => this._historyTasks.delete(task));
    this._historyTasks.add(task);
  }

  /** Attach optional recovery handlers and drain post-commit work buffered while lazy modules loaded. */
  async connectHistoryHandlers({ onNotesPersisted, onNotesPurged }) {
    this.onNotesPersisted = onNotesPersisted;
    this.onNotesPurged = onNotesPurged;
    const captures = this._pendingHistoryCaptures;
    const purgedIds = [...this._pendingHistoryPurges];
    this._pendingHistoryCaptures = [];
    this._pendingHistoryPurges.clear();
    if (captures.length) this.#capturePersistedNotes(captures);
    if (purgedIds.length) this.#removePurgedHistory(purgedIds);
    await Promise.allSettled([...this._historyTasks]);
  }

  #reportPersistError(key) {
    console.error(`[database] could not persist "${key}" — kept in memory; will retry on the next save`);
    try {
      if (this.onPersistError) this.onPersistError(key);
    } catch {
      /* ignore hook errors */
    }
  }

  /** Await the in-flight write drain — call before unload for best-effort durability. */
  async flush() {
    let drain = this.#flushWrites();
    while (drain) {
      await drain;
      drain = this._draining;
    }
    await Promise.allSettled([...this._historyTasks]);
  }

  /** Await only authoritative note/config writes; optional history stays separate. */
  async flushCurrentWrites() {
    let drain = this.#flushWrites();
    while (drain) {
      await drain;
      drain = this._draining;
    }
    return this._writeQueue.size === 0;
  }

  /** State of this exact in-memory note, never inferred from a global empty queue. */
  getNoteSaveState(id) {
    const state = { noteId: id, generation: this._vaultMeta?.generation ?? null, version: null };
    if (this._readOnly || !this._vaultMeta) return { ...state, status: 'unavailable' };
    const raw = this.notes.get(id)?.toJSON() ?? null;
    const pending = this._writeQueue.get(`note:${id}`);
    if (pending) {
      if (!jsonEquivalent(raw, pending.value)) return { ...state, status: 'dirty' };
      return {
        ...state,
        generation: pending.generation,
        status: pending.inFlight ? 'in-flight' : pending.outcome || 'pending',
      };
    }
    const version = this._noteVersions.get(id);
    const matches = raw ? JSON.stringify(raw) === this._savedNotes.get(id) : !this._savedNotes.has(id);
    if (version && matches) return { ...state, status: 'committed', version };
    return { ...state, status: raw ? 'dirty' : 'missing' };
  }

  getPersistenceStatus() {
    return {
      lastPersistedAt: this.lastPersistedAt,
      lastRevisionAt: this.lastRevisionAt,
      pendingWrites: this._writeQueue.size,
      pendingHistory: this._historyTasks.size,
      conflicts: this.conflicts.size,
      readOnly: this._readOnly,
      upgradeRequired: this.upgradeRequired,
    };
  }

  /** Keep saves acknowledged by an older NoteForge window for explicit review.
   * Never writes current notes, settings or the legacy sources. */
  async captureLegacyChanges() {
    if (this._readOnly || !this._vaultMeta || typeof this.storage.captureLegacyChanges !== 'function')
      return { status: 'inactive', captured: 0 };
    const result = await this.vault.captureLegacy(normalizeLegacyNote, this._vaultMeta);
    for (const conflict of result.conflicts) {
      this.conflicts.set(conflict.id, conflict);
      try {
        this.onConflict?.(conflict);
      } catch {
        /* UI hooks cannot change a capture. */
      }
    }
    if (result.conflicts.length) this.#emitPersistence();
    return { status: result.status, captured: result.conflicts.length };
  }

  async previewConflict(id) {
    const { previewConflict } = await import('./conflict-recovery.js');
    return previewConflict(this, id);
  }

  /** Refresh only a clean window; callers also guard drafts still owned by the UI. */
  async refreshCurrentVault(canAdopt = () => true) {
    const { refreshVault } = await import('./vault-refresh.js');
    return refreshVault(this, canAdopt, (snapshot, noteIds) => {
      this.#adoptVault(snapshot);
      this._mutationRevision++;
      this.#emit(noteIds, true);
    });
  }

  async resolveConflict(preview, action) {
    const { resolveConflict } = await import('./conflict-recovery.js');
    return resolveConflict(this, preview, action, (snapshot) => this.#adoptUnderDrafts(snapshot));
  }

  /** Adopt committed state while this window still has unsaved drafts. */
  #adoptUnderDrafts(snapshot) {
    this.#adoptVault(snapshot);
    // Keep authoritative values/versions separate from pending local drafts.
    // A draft overlay is never evidence that its contents were committed.
    for (const [key, entry] of this._writeQueue) {
      if (key.startsWith('note:')) {
        if (entry.value) this.notes.set(key.slice(5), Note.fromJSON(entry.value));
        else this.notes.delete(key.slice(5));
      } else if (key === CONFIG_KEY) {
        for (const write of entry.value) {
          if (write.remove) delete this.config[write.key];
          else this.config = { ...this.config, [write.key]: structuredClone(write.value) };
        }
      }
    }
    this.#rebuildLinkState();
    this._mutationRevision++;
    this.#emit();
  }

  /** Move this vault to records (schema 7). The caller has already offered a
   * backup. One conditional transaction converts everything or nothing, and the
   * schema 6 vault stays archived in this browser. Edits typed meanwhile keep
   * their place in the queue and save onto the converted notes.
   * @returns {Promise<boolean>} false when the vault already stores records */
  async upgradeVault() {
    if (this.schemaVersion === RECORD_SCHEMA_VERSION) return false;
    if (this._readOnly || !this._vaultMeta || typeof this.storage.migrateCurrentVault !== 'function')
      throw new Error('This vault cannot be upgraded here.');
    for (let attempt = 0; attempt < 3; attempt++) {
      this.onFlushDrafts?.();
      if (!(await this.flushCurrentWrites())) throw new Error('Some changes are not saved yet. Review them first.');
      if (this._vaultReplacing) throw new Error('Another vault operation is in progress.');
      this._vaultReplacing = true;
      try {
        const before = this._vaultMeta;
        const { status, meta } = await this.vault.upgrade(before);
        if (status === 'committed') {
          // The conversion gave each saved note its next version and each setting
          // its first. Drafts queued since then move onto exactly those versions,
          // so a save another window makes right after still conflicts.
          for (const [key, entry] of this._writeQueue) {
            if (entry.generation !== before.generation) continue;
            entry.generation = meta.generation;
            if (key.startsWith('note:')) entry.expected += this._savedNotes.has(key.slice(5)) ? 1 : 0;
            else
              for (const write of entry.value) write.expected = Object.hasOwn(this._configVersions, write.key) ? 1 : 0;
          }
          const snapshot = await this.vault.read().catch(() => {
            throw Object.assign(new Error('Your notes were updated. Reload NoteForge to open them.'), {
              updated: true,
            });
          });
          this.#adoptUnderDrafts(snapshot);
          return true;
        }
      } finally {
        this._vaultReplacing = false;
        if (this._writeQueue.size) void this.#flushWrites();
      }
      // Another window saved or upgraded first. Take its state, then decide again.
      await this.refreshCurrentVault();
      if (this.schemaVersion === RECORD_SCHEMA_VERSION) return false;
    }
    throw new Error('The vault kept changing in another window. Close other NoteForge windows and try again.');
  }

  /** The schema this vault is stored in: 6 (Markdown notes) or 7 (records). */
  get schemaVersion() {
    return this._vaultMeta?.schemaVersion ?? CURRENT_SCHEMA_VERSION;
  }

  /** A portable backup must contain one committed vault, never a mix of windows.
   * It holds exactly what is stored, so a records vault backs up its block IDs. */
  async readCommittedVault() {
    return this.#readCommitted(() => this.storage.readCurrentVault());
  }

  /** The same committed vault in the app's own note shape, for local history. */
  async readCommittedNotes() {
    const state = await this.#readCommitted(() => this.vault.read());
    return { ...state, schemaVersion: Math.min(state.schemaVersion, CURRENT_SCHEMA_VERSION) };
  }

  async #readCommitted(read) {
    if (this.startupError)
      throw new Error('A portable backup cannot be verified from this source. Download recovery source instead.');
    if (this._readOnly && this.legacySnapshot) {
      validateLegacyVault(this.legacySnapshot);
      const { data, version } = runMigrations(structuredClone(this.legacySnapshot), this.legacySnapshot.schemaVersion);
      return { schemaVersion: version, notes: data.notes, config: data.config };
    }
    const revision = this._mutationRevision;
    if (!(await this.flushCurrentWrites()))
      throw new Error('Some drafts are not saved. Resolve or export them before backing up the committed vault.');
    if (!this._vaultMeta) {
      return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        notes: this.#rawNotes().map((note) => note.toJSON()),
        config: structuredClone(this.config),
      };
    }
    const snapshot = await read();
    if (revision !== this._mutationRevision || this._writeQueue.size)
      throw new Error('Notes changed while preparing the backup. Try again after they save.');
    return {
      schemaVersion: snapshot.meta.schemaVersion,
      notes: snapshot.records.filter(([, record]) => record.value).map(([, record]) => record.value),
      config: structuredClone(snapshot.config.values),
    };
  }

  /**
   * Atomically replace the authoritative vault after a separately verified
   * restore preview. Memory is updated only after storage accepts the batch.
   */
  async replaceVault(
    { notes, config, schemaVersion = CURRENT_SCHEMA_VERSION },
    token = this.captureMutationToken(),
    { rejectStale = false } = {},
  ) {
    this.onFlushDrafts?.();
    this.#assertMutationToken(token);
    if (!Array.isArray(notes) || !config || typeof config !== 'object' || Array.isArray(config)) {
      throw new TypeError('A restore requires notes and configuration.');
    }
    const records =
      schemaVersion === RECORD_SCHEMA_VERSION && this._vaultMeta ? { notes, config, schemaVersion } : null;
    if (schemaVersion !== CURRENT_SCHEMA_VERSION && !records) {
      throw new TypeError(`Cannot restore schema ${schemaVersion}; expected schema ${CURRENT_SCHEMA_VERSION}.`);
    }
    // Stored records replace the vault as they are; the app reads them back as notes.
    if (records) ({ notes, config } = await this.vault.open(records));
    const hydrated = notes.map((note) => Note.fromJSON(note));
    const normalized = hydrated.map((note) => note.toJSON());
    const changedByModel = normalized.some((note, index) => !jsonEquivalent(note, notes[index]));
    if (changedByModel) {
      throw new TypeError('A restore note contains metadata that cannot be applied exactly.');
    }
    if (hydrated.some((note) => !note.id) || new Set(hydrated.map((note) => note.id)).size !== hydrated.length) {
      throw new TypeError('A restore cannot contain missing or duplicate note IDs.');
    }
    const rawNotes = normalized;
    const rawConfig = structuredClone(config);

    await this.flush();
    this.onFlushDrafts?.();
    this.#assertMutationToken(token);
    if (this._readOnly || this._writeQueue.size > 0 || this._draining || this._vaultReplacing) {
      this.#reportPersistError(NOTES_KEY);
      return false;
    }
    if (this._vaultMeta) return this.#replaceVersionedVault(rawNotes, rawConfig, rejectStale, records);
    let saved = false;
    const persistenceAt = new Date().toISOString();
    this._vaultReplacing = true;
    try {
      if (typeof this.storage.saveMany === 'function') {
        const backend =
          typeof this.storage.getStatus === 'function'
            ? await this.storage.getStatus()
            : typeof this.storage.status === 'function'
              ? await this.storage.status()
              : null;
        // Once IndexedDB is authoritative, a failed IDB transaction must not be
        // reported as a successful restore written only to stale fallback data.
        const allowFallback = backend?.backend !== 'indexeddb';
        this.#assertMutationToken(token);
        saved = await this.storage.saveMany(
          [
            [NOTES_KEY, rawNotes],
            [CONFIG_KEY, rawConfig],
            [SCHEMA_KEY, CURRENT_SCHEMA_VERSION],
            [PERSISTENCE_KEY, { lastPersistedAt: persistenceAt }],
          ],
          { allowFallback },
        );
      } else {
        const results = await Promise.all([
          this.storage.save(NOTES_KEY, rawNotes),
          this.storage.save(CONFIG_KEY, rawConfig),
          this.storage.save(SCHEMA_KEY, CURRENT_SCHEMA_VERSION),
          this.storage.save(PERSISTENCE_KEY, { lastPersistedAt: persistenceAt }),
        ]);
        saved = results.every(Boolean);
      }
      if (saved) {
        for (const key of [NOTES_KEY, CONFIG_KEY, SCHEMA_KEY, PERSISTENCE_KEY]) this._writeQueue.delete(key);
      }
    } catch (error) {
      console.error('[database] vault replacement transaction failed:', error);
      saved = false;
    } finally {
      this._vaultReplacing = false;
      if (!saved && this._writeQueue.size) void this.#flushWrites();
    }
    if (!saved) {
      this.#reportPersistError(NOTES_KEY);
      return false;
    }

    this.notes.clear();
    for (const note of hydrated) this.notes.set(note.id, note);
    this.config = { showGraph: false, ...rawConfig };
    this.lastPersistedAt = persistenceAt;
    this.#rebuildLinkState();
    this.#emit();
    return true;
  }

  async #replaceVersionedVault(notes, config, rejectStale, records) {
    const before = new Map(this.#rawNotes().map((note) => [note.id, note.toJSON()]));
    const timestamp = new Date().toISOString();
    this._vaultReplacing = true;
    try {
      const result = await this.vault.commit(
        {
          generation: this._vaultMeta.generation,
          sequence: this._vaultMeta.sequence,
          timestamp,
          replacement: records ?? { notes, config, schemaVersion: CURRENT_SCHEMA_VERSION },
        },
        this._vaultMeta,
      );
      if (result.status !== 'committed') {
        // The restore source stays with the caller; a stale replacement is not a draft.
        if (rejectStale) throw stalePlan();
        return false;
      }
      this.onFlushDrafts?.();
      // A draft produced while the replacement commits still belongs to the old
      // generation. Retain it locally and let its queued write fail that fence.
      const drafts = new Map(
        this.#rawNotes()
          .filter((note) => !jsonEquivalent(note.toJSON(), before.get(note.id)))
          .map((note) => [note.id, note]),
      );
      for (const [key, entry] of this._writeQueue) {
        if (key.startsWith('note:')) drafts.set(key.slice(5), entry.value ? Note.fromJSON(entry.value) : null);
      }
      this.#adoptVault({
        meta: result.meta,
        records: notes.map((note) => [note.id, { version: 1, value: note }]),
        config: { values: config, versions: Object.fromEntries(Object.keys(config).map((key) => [key, 1])) },
        conflicts: [...this.conflicts.values()],
      });
      for (const [id, draft] of drafts) {
        if (draft) this.notes.set(id, draft);
        else this.notes.delete(id);
      }
      for (const write of this._writeQueue.get(CONFIG_KEY)?.value ?? []) {
        this.config = { ...this.config, [write.key]: write.value };
      }
      this._mutationRevision++;
      this.lastPersistedAt = timestamp;
      this.#rebuildLinkState();
      this.#emit();
      return true;
    } catch (error) {
      if (error?.code === 'stale_plan') throw error;
      console.error('[database] vault replacement transaction failed:', error);
      this.#reportPersistError(NOTES_KEY);
      return false;
    } finally {
      this._vaultReplacing = false;
      if (this._writeQueue.size) void this.#flushWrites();
    }
  }

  /**
   * Durably capture current note states before a destructive operation. The
   * caller must await this boundary before applying its mutation.
   * @returns {Promise<boolean>} false when local revision history is unavailable
   */
  async captureRevisionBoundary(notes, reason) {
    const captures = (notes || []).map((note) => ({
      note: structuredClone(typeof note?.toJSON === 'function' ? note.toJSON() : note),
      reason,
      force: true,
    }));
    await this.flush();
    if (this._writeQueue.size || typeof this.onNotesPersisted !== 'function') return false;
    if (captures.length === 0) return true;
    await this.onNotesPersisted(captures);
    this.lastRevisionAt = new Date().toISOString();
    return true;
  }

  setConfig(patch) {
    this._mutationRevision++;
    this.config = { ...this.config, ...patch };
    if (this._vaultMeta) {
      const pending = this._writeQueue.get(CONFIG_KEY)?.value ?? [];
      const byKey = new Map(pending.map((write) => [write.key, write]));
      for (const [key, value] of Object.entries(patch))
        byKey.set(key, {
          key,
          value: structuredClone(value),
          expected:
            byKey.get(key)?.expected ?? (Object.hasOwn(this._configVersions, key) ? this._configVersions[key] : 0),
        });
      this.#queueWrite(CONFIG_KEY, [...byKey.values()]);
    } else this.#queueWrite(CONFIG_KEY, this.config);
  }

  // --- derived link indexes ----------------------------------------------

  #identitySignature(note) {
    return JSON.stringify([
      normalizeTitle(note?.title),
      ...(Array.isArray(note?.aliases) ? note.aliases.map(normalizeTitle) : []),
      Boolean(note?.isTrashed),
      Boolean(note?.isArchived),
    ]);
  }

  #pushIndex(index, key, note) {
    if (!key) return;
    const entries = index.get(key) || [];
    entries.push(note);
    index.set(key, entries);
  }

  #rebuildResolutionIndexes() {
    this._titleIndex.clear();
    this._aliasIndex.clear();
    this._identitySignatures.clear();
    for (const note of this.getAllNotes()) {
      this.#pushIndex(this._titleIndex, normalizeTitle(note.title), note);
      for (const alias of note.aliases || []) this.#pushIndex(this._aliasIndex, normalizeTitle(alias), note);
      this._identitySignatures.set(note.id, this.#identitySignature(note));
    }
  }

  #rebuildLinkState() {
    this.#rebuildResolutionIndexes();
    this._knowledgeIndex?.rebuild();
  }

  #resolveFromIndexes(title) {
    const key = normalizeTitle(title);
    if (!key) return { status: 'missing', key, note: null, via: null, candidates: [] };
    // A save can replace the note object without changing its name, so read the current one.
    const current = (notes = []) => [
      ...new Map(notes.map((note) => [note.id, this.notes.get(note.id) ?? note])).values(),
    ];
    const canonical = current(this._titleIndex.get(key));
    if (canonical.length === 1)
      return { status: 'resolved', key, note: canonical[0], via: 'title', candidates: canonical };
    if (canonical.length > 1) return { status: 'ambiguous', key, note: null, via: 'title', candidates: canonical };
    const aliases = current(this._aliasIndex.get(key));
    if (aliases.length === 1) return { status: 'resolved', key, note: aliases[0], via: 'alias', candidates: aliases };
    if (aliases.length > 1) return { status: 'ambiguous', key, note: null, via: 'alias', candidates: aliases };
    return { status: 'missing', key, note: null, via: null, candidates: [] };
  }

  /** Unique canonical and alias targets used by autocomplete/mention analysis. */
  linkCandidates() {
    const candidates = [];
    for (const [key, notes] of this._titleIndex) {
      const unique = [...new Map(notes.map((note) => [note.id, note])).values()];
      if (unique.length === 1)
        candidates.push({ name: unique[0].title, targetId: unique[0].id, targetTitle: unique[0].title, key });
    }
    for (const [key, notes] of this._aliasIndex) {
      if (this._titleIndex.has(key)) continue; // canonical title always outranks aliases
      const unique = [...new Map(notes.map((note) => [note.id, note])).values()];
      if (unique.length !== 1) continue;
      const alias = unique[0].aliases.find((value) => normalizeTitle(value) === key);
      if (alias) candidates.push({ name: alias, targetId: unique[0].id, targetTitle: unique[0].title, key });
    }
    return candidates;
  }

  /** Rebuild every derived link from the notes: titles, edges and mentions.
   * @returns {Promise<{edges:number, corrected:number}>} */
  async rebuildLinks() {
    const index = await this.initializeKnowledgeIndex();
    this.#rebuildResolutionIndexes();
    const result = index.repair();
    this.#emit([]);
    return result;
  }

  /** Load the rebuildable contextual-link index after the first usable note. */
  async initializeKnowledgeIndex() {
    if (this._knowledgeIndex) return this._knowledgeIndex;
    if (this._knowledgeReady) return this._knowledgeReady;
    this._knowledgeReady = import('./knowledge-index.js')
      .then(({ KnowledgeIndex }) => {
        this._knowledgeIndex = new KnowledgeIndex(this);
        this.#emit([]);
        return this._knowledgeIndex;
      })
      .catch((error) => {
        this._knowledgeReady = null;
        throw error;
      });
    return this._knowledgeReady;
  }

  // --- CRUD ---------------------------------------------------------------

  saveNote(note, options = {}) {
    return this.saveNoteWithReceipt(note, options).note;
  }

  /** Submit a snapshot and return its first terminal write result separately from the mutable model. */
  saveNoteWithReceipt(
    note,
    { captureRevision = true, reason = 'autosave', allowIdentityConflicts = false, contains = null } = {},
  ) {
    const previousIdentity = this._identitySignatures.get(note.id) ?? null;
    this.notes.set(note.id, note);
    const nextIdentity = this.#identitySignature(note);
    if (previousIdentity !== nextIdentity) {
      this.#rebuildResolutionIndexes();
      this._knowledgeIndex?.rebuild();
    } else {
      this._knowledgeIndex?.refreshSource(note);
    }
    const captures = captureRevision ? [{ note: note.toJSON(), reason }] : [];
    const completion =
      this.#persist(captures, [], [note.id], allowIdentityConflicts, contains) ??
      Promise.resolve({
        status: 'unavailable',
        noteId: note.id,
        generation: null,
        version: null,
        note: structuredClone(note.toJSON()),
      });
    this.#emit([note.id]);
    return { note, completion };
  }

  createNote(fields = {}, options = {}) {
    return this.createNoteWithReceipt(fields, options).note;
  }

  createNoteWithReceipt(
    fields = {},
    { allowIdentityConflicts = false, captureRevision = false, reason = 'autosave', contains = null } = {},
  ) {
    const note = new Note(fields);
    if (!allowIdentityConflicts) {
      const identity = this.#validateIdentityCandidate(null, note.title, note.aliases);
      if (!identity.valid) {
        const error = new Error(identity.message);
        error.code = identity.code;
        error.collision = identity.collision;
        throw error;
      }
      note.title = identity.title;
      note.aliases = identity.aliases;
    }
    // A brand-new blank/default state is not useful history. Its first durable
    // user edit becomes the initial revision boundary instead.
    return this.saveNoteWithReceipt(note, { captureRevision, reason, allowIdentityConflicts, contains });
  }

  /** Live child notes of `id` (direct children only). */
  childrenOf(id) {
    return this.getAllNotes().filter((n) => n.parentId === id);
  }

  /** Live ancestor chain of `id`, top-most first (excludes the note itself). */
  ancestorsOf(id) {
    return ancestorChain(this.getAllNotes(), id);
  }

  /**
   * Reparent a note (parentId = null for top level). Rejects self-parenting,
   * cycles (parent can't be a descendant), and parents outside the requested
   * lifecycle scope. Merge import may explicitly include archived notes.
   * @param {{ includeArchived?:boolean }} options
   * @returns {boolean} whether the move was applied.
   */
  setParent(id, parentId, { includeArchived = false } = {}) {
    const inScope = (noteId) => {
      if (!includeArchived) return this.getNote(noteId);
      const candidate = this.notes.get(noteId);
      return candidate && !candidate.isTrashed ? candidate : null;
    };
    const note = inScope(id);
    if (!note) return false;
    const next = parentId || null;
    if (next === note.parentId) return true; // no-op
    if (next !== null) {
      if (next === id) return false;
      if (!inScope(next)) return false; // parent must be available in the same lifecycle scope
      const candidates = includeArchived ? this.getNotesInScope('nontrash') : this.getAllNotes();
      if (isDescendant(candidates, id, next)) return false; // would create a cycle
    }
    note.parentId = next; // structural change only — don't touch updatedAt
    this._knowledgeIndex?.edges.refresh(note);
    this.#persist([], [], [id]);
    this.#emit([id]);
    return true;
  }

  /** Pin or unpin a live note. Returns the new pinned state (or null if absent). */
  setPinned(id, pinned) {
    const note = this.getNote(id);
    if (!note) return null;
    note.setPinned(pinned);
    this.#persist([], [], [id]);
    this.#emit([id]);
    return note.pinned;
  }

  /** Move a note to the Trash (recoverable). Returns true if it was live. */
  deleteNote(id) {
    const note = this.notes.get(id);
    if (!note || note.isTrashed) return false;
    note.markTrashed();
    this.#rebuildLinkState();
    this.#persist([], [], [id]);
    this.#emit([id]);
    return true;
  }

  /** Restore a note from the Trash. Returns true if it was trashed. */
  restoreNote(id) {
    const note = this.notes.get(id);
    if (!note?.isTrashed) return false;
    note.restore();
    this.#rebuildLinkState();
    this.#persist([], [], [id]);
    this.#emit([id]);
    return true;
  }

  /** Move one active note to Archive while retaining hierarchy and identity. */
  archiveNote(id) {
    const note = this.getNote(id);
    if (!note) return false;
    const before = note.toJSON();
    note.markArchived();
    this.#rebuildLinkState();
    this.#persist([{ note: before, reason: 'pre_archive' }], [], [id]);
    this.#emit([id]);
    return true;
  }

  /** Restore one archived note to active scope, rejecting identity ambiguity. */
  unarchiveNote(id) {
    const note = this.getArchivedNote(id);
    if (!note) return false;
    const identity = this.validateNewLinkIdentity(note.title, note.aliases);
    if (!identity.valid) {
      const error = new Error(identity.message);
      error.code = identity.code;
      throw error;
    }
    const before = note.toJSON();
    note.unarchive();
    this.#rebuildLinkState();
    this.#persist([{ note: before, reason: 'pre_unarchive' }], [], [id]);
    this.#emit([id]);
    return true;
  }

  /** Permanently remove a single note (from the Trash or otherwise). */
  purgeNote(id) {
    const existed = this.notes.delete(id);
    if (existed) {
      this.#rebuildLinkState();
      this.#persist([], [id], [id]);
      this.#emit([id]);
    }
    return existed;
  }

  /** Permanently remove every trashed note. Returns how many were purged. */
  emptyTrash() {
    let purged = 0;
    const purgedIds = [];
    for (const note of this.#rawNotes()) {
      if (note.isTrashed) {
        this.notes.delete(note.id);
        purgedIds.push(note.id);
        purged++;
      }
    }
    if (purged) {
      this.#rebuildLinkState();
      this.#persist([], purgedIds, purgedIds);
      this.#emit(purgedIds);
    }
    return purged;
  }

  /** An active note by id, or null (Archive and Trash require explicit scope). */
  getNote(id) {
    const note = this.notes.get(id);
    return note && !note.isTrashed && !note.isArchived ? note : null;
  }

  /** All active notes (excludes Archive and Trash). */
  getAllNotes() {
    return this.#rawNotes().filter((n) => !n.isTrashed && !n.isArchived);
  }

  getArchivedNote(id) {
    const note = this.notes.get(id);
    return note && !note.isTrashed && note.isArchived ? note : null;
  }

  getArchived() {
    return this.#rawNotes()
      .filter((note) => !note.isTrashed && note.isArchived)
      .sort((a, b) => new Date(b.archivedAt) - new Date(a.archivedAt));
  }

  getNotesInScope(scope = 'active') {
    if (scope === 'archived') return this.getArchived();
    if (scope === 'trash') return this.getTrash();
    if (scope === 'nontrash') return this.#rawNotes().filter((note) => !note.isTrashed);
    if (scope === 'all') return this.#rawNotes();
    return this.getAllNotes();
  }

  /** Trashed notes, most-recently-deleted first. */
  getTrash() {
    return this.#rawNotes()
      .filter((n) => n.isTrashed)
      .sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
  }

  /** Live notes sorted most-recently-updated first. */
  getNotesSorted() {
    return this.getAllNotes().sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  }

  // --- resolution & search ------------------------------------------------

  /** Canonical-title-first, unique-alias-second resolution with ambiguity detail. */
  resolveTitleResult(title) {
    const result = this.#resolveFromIndexes(title);
    return {
      ...result,
      candidates: result.candidates.map((note) => ({ id: note.id, title: note.title })),
    };
  }

  /** Resolve a wikilink target to one live Note, never guessing ambiguity. */
  resolveTitle(title) {
    return this.#resolveFromIndexes(title).note;
  }

  /** Canonical live titles. */
  allTitles() {
    return this.getAllNotes().map((n) => n.title);
  }

  /** Every currently resolvable canonical title or unique alias. */
  allLinkNames() {
    return this.linkCandidates().map((candidate) => candidate.name);
  }

  #validateIdentityCandidate(noteId, title, aliases = []) {
    const storedTitle = String(title ?? '').trim();
    const titleKey = normalizeTitle(storedTitle);
    if (!titleKey) return { valid: false, code: 'blank_title', message: 'A note title cannot be blank.' };
    const normalizedAliases = normalizeAliases(aliases, storedTitle);
    const proposed = [
      { kind: 'title', value: storedTitle, key: titleKey },
      ...normalizedAliases.map((value) => ({ kind: 'alias', value, key: normalizeTitle(value) })),
    ];
    for (const other of this.getAllNotes()) {
      if (other.id === noteId) continue;
      const otherNames = [other.title, ...(other.aliases || [])];
      for (const candidate of proposed) {
        const collision = otherNames.find((value) => normalizeTitle(value) === candidate.key);
        if (collision) {
          return {
            valid: false,
            code: 'identity_collision',
            message: `“${candidate.value}” already identifies “${other.title}”. Choose a unique title.`,
            collision: { noteId: other.id, noteTitle: other.title, value: collision, kind: candidate.kind },
          };
        }
      }
    }
    return { valid: true, title: storedTitle, aliases: normalizedAliases };
  }

  validateLinkIdentity(noteId, title, aliases = []) {
    const current = this.getNote(noteId);
    if (!current) return { valid: false, code: 'missing_note', message: 'The note no longer exists.' };
    return this.#validateIdentityCandidate(noteId, title, aliases);
  }

  /** Validate a proposed live identity before an interactive create. */
  validateNewLinkIdentity(title, aliases = []) {
    return this.#validateIdentityCandidate(null, title, aliases);
  }

  /** Return a canonical title that cannot resolve to any live title or alias. */
  availableTitle(requested = 'Untitled') {
    const base = String(requested ?? '').trim() || 'Untitled';
    if (this.validateNewLinkIdentity(base).valid) return base;
    for (let suffix = 2; suffix < 100_000; suffix += 1) {
      const candidate = `${base} ${suffix}`;
      if (this.validateNewLinkIdentity(candidate).valid) return candidate;
    }
    throw new Error('Could not generate a unique note title.');
  }

  /** Atomic persistence boundary used by previewed, lazily loaded link tools. */
  async commitPlannedNotes(
    replacements,
    captures,
    reason,
    token = this.captureMutationToken(),
    captureSafety = (notes, why) => this.captureRevisionBoundary(notes, why),
  ) {
    this.onFlushDrafts?.();
    this.#assertMutationToken(token);
    const expected = captures.map((note) => structuredClone(typeof note?.toJSON === 'function' ? note.toJSON() : note));
    const replacementById = new Map(replacements.map((raw) => [raw.id, Note.fromJSON(structuredClone(raw))]));
    if (replacementById.size !== replacements.length) throw new TypeError('Duplicate planned note identity.');
    const assertSources = () => {
      this.onFlushDrafts?.();
      this.#assertMutationToken(token);
      if (expected.some((raw) => !jsonEquivalent(this.notes.get(raw.id)?.toJSON(), raw))) {
        throw stalePlan('Notes changed after this preview. Review an updated plan before applying it.');
      }
    };
    assertSources();
    await this.flush();
    assertSources();
    if (this._readOnly || this._writeQueue.size || this._draining || this._vaultReplacing)
      throw new Error('Current note changes are still pending; try again after they save.');
    const historyAvailable = await captureSafety(expected, reason);
    assertSources();
    if (!historyAvailable)
      throw new Error('Browser-local revision history is unavailable, so this source rewrite was not applied.');

    const persistenceAt = new Date().toISOString();
    let saved = false;
    this._vaultReplacing = true;
    try {
      if (this._vaultMeta) {
        const mutation = {
          generation: this._vaultMeta.generation,
          sequence: this._vaultMeta.sequence,
          timestamp: persistenceAt,
          // A rejected plan is replanned by its caller, never stored as a draft.
          notes: [...replacementById].map(([id, note]) => ({
            id,
            expected: this._noteVersions.get(id) ?? 0,
            value: note.toJSON(),
          })),
        };
        const result = await this.vault.commit(mutation, this._vaultMeta);
        if (result.status !== 'committed')
          throw stalePlan('Notes changed after this preview. Review an updated plan before applying it.');
        // Flush against the original versions before acknowledging this batch.
        // Buffered UI typing is a draft even when its debounce has not fired.
        this.onFlushDrafts?.();
        this._vaultMeta = result.meta;
        for (const write of mutation.notes) {
          this._noteVersions.set(write.id, write.expected + 1);
          this._savedNotes.set(write.id, JSON.stringify(write.value));
        }
        saved = true;
      } else {
        // Compatibility for injected legacy backends. Production IDB uses the
        // conditional transaction above; unavailable production storage is read-only.
        const rawNotes = this.#rawNotes().map((note) => (replacementById.get(note.id) || note).toJSON());
        if (typeof this.storage.saveMany === 'function') {
          const backend =
            typeof this.storage.getStatus === 'function'
              ? await this.storage.getStatus()
              : typeof this.storage.status === 'function'
                ? await this.storage.status()
                : null;
          assertSources();
          saved = await this.storage.saveMany(
            [
              [NOTES_KEY, rawNotes],
              [PERSISTENCE_KEY, { lastPersistedAt: persistenceAt }],
            ],
            { allowFallback: backend?.backend !== 'indexeddb' },
          );
        } else {
          saved = await this.storage.save(NOTES_KEY, rawNotes);
          if (saved) await this.storage.save(PERSISTENCE_KEY, { lastPersistedAt: persistenceAt });
        }
      }
      if (!saved) throw new Error('The planned source rewrite could not be saved; no in-memory notes were changed.');
      // New drafts can arrive while the transaction is in flight. Keep them and
      // their original base versions: their queued saves must conflict, not
      // silently undo this committed operation. Unaffected drafts save normally.
      const sources = new Map(expected.map((raw) => [raw.id, raw]));
      for (const [id, note] of replacementById) {
        if (this._writeQueue.has(`note:${id}`)) continue;
        if (sources.has(id) && !jsonEquivalent(this.notes.get(id)?.toJSON(), sources.get(id))) continue;
        this.notes.set(id, note);
      }
      this._mutationRevision++;
      this.lastPersistedAt = persistenceAt;
      this.#rebuildLinkState();
      this.#emit();
      return true;
    } finally {
      this._vaultReplacing = false;
      if (this._writeQueue.size) void this.#flushWrites();
    }
  }

  backlinkOccurrencesFor(id) {
    return this._knowledgeIndex?.backlinkOccurrencesFor(id) || [];
  }

  unlinkedMentionsFor(id) {
    return this._knowledgeIndex?.unlinkedMentionsFor(id) || [];
  }

  /** A trashed note whose title matches (case-insensitive), or null. Lets the
   *  app restore a trashed note instead of forking a duplicate-title note when a
   *  [[wikilink]] to it is followed. */
  findTrashedByTitle(title) {
    const key = normalizeTitle(title);
    return this.getTrash().find((n) => normalizeTitle(n.title) === key) || null;
  }

  searchNotes(query) {
    const q = query.trim().toLowerCase();
    if (!q) return this.getNotesSorted();
    return this.getNotesSorted().filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  // --- tags ---------------------------------------------------------------

  /** Map of tag -> count over live notes, computed fresh. */
  tagCounts() {
    const counts = new Map();
    for (const note of this.getAllNotes()) {
      for (const tag of note.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return counts;
  }

  notesByTag(tag) {
    return this.getNotesSorted().filter((n) => n.tags.includes(tag));
  }

  // --- link graph ---------------------------------------------------------

  /** Unique live source notes that link to the given note. */
  backlinksFor(id) {
    if (!this._knowledgeIndex) {
      return this.getAllNotes().filter(
        (source) => source.id !== id && source.outgoingLinks().some((target) => this.resolveTitle(target)?.id === id),
      );
    }
    const ids = new Set(this.backlinkOccurrencesFor(id).map((occurrence) => occurrence.sourceId));
    return [...ids].map((sourceId) => this.getNote(sourceId)).filter(Boolean);
  }

  /**
   * Directed link graph over live notes.
   * @returns {{ nodes: Note[], edges: {source:string,target:string}[] }}
   */
  graph() {
    const nodes = this.getAllNotes();
    if (this._knowledgeIndex) return { nodes, edges: this._knowledgeIndex.graphEdges() };
    const edges = [];
    for (const source of nodes) {
      const targets = new Set(
        source
          .outgoingLinks()
          .map((target) => this.resolveTitle(target)?.id)
          .filter(Boolean),
      );
      for (const target of targets) if (target !== source.id) edges.push({ source: source.id, target });
    }
    return { nodes, edges };
  }
}
