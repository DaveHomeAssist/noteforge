// Pure schema versioning for the persisted payload. Kept free of any storage /
// DOM dependency so it can be unit-tested in Node and reasoned about in
// isolation. The Database loads the raw records, runs them forward to
// CURRENT_SCHEMA_VERSION, and persists the result plus the new version.
//
// A "payload" is the combined, storable app state:
//   { notes: Array<noteJSON>, config: object }
//
// Each entry in MIGRATIONS[v] upgrades a payload from version v-1 to v. Add a
// new numbered function whenever the on-disk shape changes; never edit an old
// one (users may still be on that version).

export const CURRENT_SCHEMA_VERSION = 6;

// Schema 7 keeps the app's note shape and changes how it is stored: records
// instead of Markdown strings (docs/architecture/record_model_v7.md). It is
// reached from schema 6 through VaultGateway.upgrade(), with a backup first,
// never as a step of runMigrations().
export const RECORD_SCHEMA_VERSION = 7;

const MIGRATIONS = {
  // v0 -> v1: introduce soft-delete. Every note gains an explicit `deletedAt`
  // (null = live). Older exports simply lacked the field.
  1: (payload) => {
    const notes = Array.isArray(payload.notes)
      ? payload.notes.map((n) => ({ ...n, deletedAt: n && n.deletedAt != null ? n.deletedAt : null }))
      : payload.notes;
    return { ...payload, notes };
  },
  // v1 -> v2: introduce pinning. Every note gains an explicit `pinned` flag.
  2: (payload) => {
    const notes = Array.isArray(payload.notes)
      ? payload.notes.map((n) => ({ ...n, pinned: !!n?.pinned }))
      : payload.notes;
    return { ...payload, notes };
  },
  // v2 -> v3: introduce the outline tree. Every note gains an explicit `parentId`.
  3: (payload) => {
    const notes = Array.isArray(payload.notes)
      ? payload.notes.map((n) => ({ ...n, parentId: n && typeof n.parentId === 'string' ? n.parentId : null }))
      : payload.notes;
    return { ...payload, notes };
  },
  // v3 -> v4: introduce canonical-title aliases. Stored spelling/order is
  // preserved while invalid/duplicate values are removed by the Note model.
  4: (payload) => {
    const notes = Array.isArray(payload.notes)
      ? payload.notes.map((n) => ({ ...n, aliases: Array.isArray(n?.aliases) ? n.aliases : [] }))
      : payload.notes;
    return { ...payload, notes };
  },
  // v4 -> v5: Archive is distinct from Trash. Active notes receive an explicit
  // null timestamp; imported forward-shaped timestamps remain intact.
  5: (payload) => {
    const notes = Array.isArray(payload.notes)
      ? payload.notes.map((n) => ({ ...n, archivedAt: typeof n?.archivedAt === 'string' ? n.archivedAt : null }))
      : payload.notes;
    return { ...payload, notes };
  },
  // v5 -> v6: declare the deferred, revision-protected alias-to-frontmatter
  // migration. The pure migration never rewrites Markdown; Phase5Controller
  // completes it through the normal durable/revision boundary once recovery is
  // available, or records the notes whose malformed YAML needs manual repair.
  6: (payload) => ({
    ...payload,
    config: {
      ...(payload.config || {}),
      frontmatterAliasMigration: payload.config?.frontmatterAliasMigration || {
        version: 0,
        status: 'pending',
        blocked: [],
      },
    },
  }),
};

/**
 * Detect the schema version of an already-loaded payload. Used only when no
 * explicit version record exists (legacy data): version 0.
 */
export function detectVersion(storedVersion) {
  return Number.isInteger(storedVersion) && storedVersion >= 0 ? storedVersion : 0;
}

/**
 * Run `payload` forward from `fromVersion` to CURRENT_SCHEMA_VERSION.
 * @returns {{ data: { notes?: object[], config?: object }, version: number, migrated: boolean }}
 */
export function runMigrations(payload, fromVersion) {
  let data = payload || {};
  let v = detectVersion(fromVersion);
  const start = v;
  while (v < CURRENT_SCHEMA_VERSION) {
    v += 1;
    const step = MIGRATIONS[v];
    if (step) data = step(data);
  }
  return { data, version: CURRENT_SCHEMA_VERSION, migrated: v !== start };
}
