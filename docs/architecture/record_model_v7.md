# Record model, schema v7

Phase 2 of [NoteForge 2](../roadmap/NOTEFORGE_2_ROADMAP.md). Decision to build: Dave, 2026-12-23 ("Phase 2 next").

A note used to be stored as one Markdown string. Schema v7 stores it as blocks with permanent IDs and typed properties. Markdown (NFM) is an exact projection of that record, so nothing about a note's text changes.

## What is stored

| Record | Shape | Code |
| --- | --- | --- |
| Note | `{ ...metadata, record }`; no `content` field | `src/core/record-codec.js` |
| Block record | `{ v: 1, front?, eol?, blocks[], tail? }` | `src/core/note-record.js` |
| Block | `{ id, type, text, meta?, raw?, gap? }` | `src/core/note-record.js` |
| Frontmatter | `{ src, props: [{ key, type, value }], invalid? }` | `src/core/property-records.js` |
| Setting | `app/<name>` or `space/<name>`, each with its own version | `src/core/settings-record.js` |
| Edge | derived, never stored | `src/core/edge-index.js` |

Storage keys, versions, conflicts and transactions are the ones from [durable writes](../implementation/durable_writes.md). IndexedDB stays at version 1. The activation marker's `schemaVersion` says which shape a vault holds.

### Blocks

- **Meaning first.** `type`, `text` and `meta` say what the block is. `raw` is stored only when the canonical serializer would not reproduce the author's bytes, and `gap` only when the space before the block is unusual. To edit a block, change its meaning and delete `raw`. Every other block keeps its bytes.
- **IDs are permanent.** Every block of every type has one, unique within its note. It is not written into the Markdown. A block first seen with a `^anchor` takes the anchor as its ID; after that the anchor is an alias and can change without changing the ID.
- **IDs survive a text edit.** When Markdown is saved, blocks are matched to the stored ones by anchor, then by identical meaning (a moved block is recognised), then by likeness between their neighbours. A block that matches nothing gets a new ID.
- **Children and marks are read, not stored.** Nesting comes from `indent` and order, and inline marks come from `text`. Storing either would give one fact two homes. `parent` is reserved on blocks for Phase 4.

### Properties

- `src` is the author's frontmatter, byte for byte. `props` is what exactly those bytes say. One function, `typeFrontmatter()`, writes both.
- `type` is what the value is on its own: text, number, checkbox, date, date range, select, status, multi-select, url, email, phone, relation, person, files, icon, rollup, formula, created time, edited time or json.
- A collection column can declare a narrower type. `readAs()` applies it and reports a mismatch. It never changes the note.
- A date range is an ISO interval in the Markdown: `2026-12-01/2026-12-05`.
- A value JSON cannot hold (`.inf`, `.nan`) keeps its place with no `value`. The source still has it.
- `notion_id` and unknown properties need no special case. They are properties.

### Aliases

Aliases live in the frontmatter. A stored `aliases` list appears only while the frontmatter does not say the same thing, for example when its YAML is broken. The reconciler in `src/app/phase5.js` still runs in memory, because vaults on schema 6 need it. It can go when schema 6 vaults are no longer opened for editing.

### Settings

The prefix says who owns a setting: the person (`app/`) or this vault (`space/`). A setting NoteForge does not know belongs to the vault and is kept. The app reads plain names.

## Reading and writing

`VaultGateway` (`src/core/vault-gateway.js`) is the only path between the app and a stored vault. It reads the marker, and for schema 7 it translates with the codec, which loads only then. Above it the app sees one note shape with Markdown in `content`. Below it storage sees exactly what is stored. A write reads the stored note first so block IDs carry over; the version check in the commit still decides whether the write lands.

| Consumer | Shape it holds |
| --- | --- |
| Editor, search, Collections, views, export | Markdown and frontmatter, unchanged |
| Portable backup of a schema 7 vault | Records, so block IDs survive a restore |
| Revision history and local snapshots | Markdown; a restore keeps the IDs of blocks it can match |
| Conflict drafts | Whatever the vault held when they were saved; both read |

## Moving from v6 to v7

1. A new or empty vault starts on schema 7.
2. A vault with notes stays on schema 6, fully usable, and shows an offer: **Back up and update** or **Later**. Later hides it for that window. The command palette keeps "Update note format".
3. Accepting flushes edits, then builds, verifies and downloads a portable backup. If that fails, nothing converts.
4. Every note and setting is converted in memory and read back. If one differs by a byte, nothing converts and the message names the note.
5. One IndexedDB transaction writes the records, archives the whole schema 6 vault under `vault:schema-backup:6:<generation>`, and starts a new generation. It commits only if the vault is still the one that was read.
6. Edits typed meanwhile move onto the converted versions and save normally.

Drafts waiting for conflict review postpone the offer.

| What happens | Result |
| --- | --- |
| The conversion is interrupted | The transaction aborts. The vault is still schema 6 and unchanged. |
| Another window saved first | The conversion takes that state and tries again, three times at most. |
| Another current window is open | It adopts schema 7 on its next refresh. An unsaved draft there becomes a review item. |
| A window from an older build is open | Its saves fail the generation check and become review items. |
| A tab from before 1.3.0 saves | Captured for review, as before. |
| A schema 6 backup is restored into a schema 7 vault | It is converted. Notes the vault still holds keep their block IDs. |
| A schema 7 backup is restored into a schema 6 vault | The vault moves to schema 7. |

### Going back

An older NoteForge build refuses a schema 7 vault and opens its read-only recovery screen, so it cannot damage one. **Any rollback of the live app must keep the schema 7 reader.** To return a vault to schema 6, restore the downloaded backup into a fresh profile, or read the archived schema 6 vault from a storage archive.

## Edge index

One set of typed edges between live notes: `parent`, `link`, `embed` and `relation` (a quoted wikilink in a property, labelled with that property). Backlinks and the graph read it. Relations do not count as backlinks yet, so nothing visible changes. "Rebuild links and backlinks" in the command palette rereads every note and says how many edges were out of date. The sidebar tree still reads `parentId` directly, because it renders before the index loads.

## What later phases build on

- **Collections (Phase 3).** Relation columns use `relation` edges, and a future `targets` list of note IDs beside the value. Rollups and formulas read `readAs()`. Saved views stay in the collection note.
- **Editor (Phase 4).** An edit addresses a block by ID, changes its meaning and drops its `raw`. Comments attach to block IDs.
- **Sync (Phase 8).** Units are the block, the property and the setting. Each has a stable identity, and the author's bytes are never the merge unit.

## Evidence

- `test/record-model.test.mjs`: golden corpus, all NFM corpus cases and 1,000 generated notes, byte for byte.
- `test/record-vault.test.mjs`: properties, settings, codec, gateway, backups and edges.
- `test/e2e/record-vault.spec.mjs`: conversion, interruption, second window, conflicts, legacy saves, restores, a 5,000-note save and the offer, in Chromium, Firefox and WebKit.
