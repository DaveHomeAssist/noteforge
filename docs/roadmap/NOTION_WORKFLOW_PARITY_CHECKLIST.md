# Notion-workflow parity checklist (Phase 2 / Phase 3)

Queue task: **Q-012**. Assessed against `main` at `68cd181` (feature code identical to `3adc829`, the Q-007 views commit; `68cd181` and the Q-012 claim only touch `QUEUE.md`).
Date: 2026-12-22, about 5:50 AM ET. Author: grokbot:ground-lift.

**Sources.** Local files only. No live Notion calls and no Notion writes were made for this checklist.

- `docs/roadmap/NOTEFORGE_2_ROADMAP.md` (Phase 2 record model, Phase 3 collections and views) and `QUEUE.md` (Q-005 to Q-014).
- `src/utils/collections.js`, `src/utils/notion-import.js`, `src/components/collection-view.js`, `src/core/backup.js`, `src/utils/vault.js`, `src/utils/vault-import.js`.
- `test/collections.test.mjs` (21 tests) and `test/e2e/collections-{table,board,views}.spec.mjs`.
- `docs/EQUIPMENT_PLATFORM_CONTRACT.md` and `docs/EQUIPMENT_PLATFORM_ADAPTER.md` (ECP-1.0).
- Local copy of the PRJ | NoteForge page fetched 2026-12-20 (`/workspace/gl8-queue-1221/notion-prj-noteforge.md`): its long-term goal callout and "Next Step" property are where this checklist comes from, and its parent is `DB | Projects & Software`.
- Local equipment catalogs `/workspace/nnp-sync-trial/gear/assets/nnc-*-catalog.json` (16 No Nonsense Collective gear catalogs, schema 1.1).

## 1. Dave's Notion workflows being mapped

### 1.1 `DB | Projects & Software` (72 properties)

The shape was read from Notion, read-only, on 2026-12-20 and is recorded in `test/collections.test.mjs` (`projectsSchema()`).
72 = 1 title + 14 text + 9 select + 1 status + 4 multi-select + 5 date + 3 url + 1 number + 4 checkbox + 13 relation + 8 rollup + 4 formula + 1 person + 2 place + 1 created_time + 1 last_edited_time.

Workflows Dave runs on it, taken from the saved views in that fixture and the PRJ page properties:

| Workflow | Notion behaviour | NoteForge target |
|---|---|---|
| Active Projects table | Filter `Archived` is false, sort `Priority` descending, show Status / Priority / Health / Next Step | Table view with filters, sorts, visible columns |
| Board by Status | Status lanes (to_do / in_progress / complete groups) | Board view grouped by status |
| BLOCKED AND WAITING | `Archived` is not true AND `Status` is Blocked or Waiting | Multi-filter view, any-of on status |
| Missing Record Role | `Record Role` is empty | `empty` filter |
| Related work | 13 relation properties (Tasks, Dev Logs, Audits, Workstation Rows, Parent item, Sub-item, ...) | Relation columns, later a shared edge index |
| Derived status | 8 rollups (Dev Log Count, Latest Dev Log, WS Light, WS Needs Dave, ...) and 4 formulas (Progress, Meta, Latest Activity, Localization Key) | Rollup / formula columns |
| Sources | `Canonical Source`, `Hub Page`, `Primary link` URLs; `Local Path` | URL columns and source fields |
| Dates | Start / Due / Completed / Last Update / Date; Created / Edited system times | Date columns, Calendar and Timeline |

### 1.2 Equipment / component manifest (candidate collection)

PRJ | NoteForge names the equipment manifest as the proposed representative database workflow: related equipment, components, ports, sources, owned units, rigs and observations, with explicit ID, relation and export/restore contracts. ECP-1.0 adds: keep equipment IDs separate from NoteForge IDs and link them by explicit mapping; keep unknown, reported and inferred values distinct; keep source claims separate from observations; preserve unknown fields.

The local NNC catalogs stand in for that manifest. Each catalog has a model record (`guide_id`, `revision`, `owner`, `dimensions_mm`, `weight_kg`, `model_limits`), `sources[]` (`source_id`, `label`, `locator`, `scope`) and `components[]` (`component_id`, `label`, `category`, `kind`, `purpose`, `confidence`, `geometry_status`, `source_ids`, `limits`, `action`, `aliases`). Totals: **16 models, 149 components, 61 sources**.

For the probe, the catalogs were turned into three Notion-style CSV exports (Equipment Models, Equipment Components, Equipment Sources) with relation cells written as `Title (https://www.notion.so/Slug-<32hex>)`, the way Notion CSV exports write relations. The 32-hex ids are synthetic stand-ins, because the catalogs carry string IDs, not Notion page ids. The probe script is not checked in; its results are below.

Probe results (Node, in-memory storage backend):

| Check | Result |
|---|---|
| Import three CSVs | 16 + 149 + 61 rows created, 0 skipped, no warnings; three collections |
| Inferred types, components | Component ID, Label, Purpose, Limits text; Category, Kind, Confidence, Geometry Status, Action select; Aliases text (comma list, not multi-select); Model relation; Sources relation |
| Inferred types, models | Weight kg number; Revision, Owner, Units, Model Limits select; Components and Sources relation |
| Relation links | 612 `[[wikilink]]` relation entries written, **612 resolve** to an imported row title |
| Relation ids | `notion_relations` keeps each target's title and Notion id |
| Board grouped by Kind | chassis 16, connector 76, control 32, display 3, driver 6, indicator 3, light 5, mount 4, tank 1, vent 3 (matches the catalog counts) |
| Filter Confidence = Documented | 115 of 149 components |
| Equipment ID vs note ID | `Component ID` = `cdj.jog` kept as a text property; the row's NoteForge id is a separate generated id (`mxykq0s4-q7wwyq`). Good for ECP-1.0 (IDs stay separate), but nothing enforces uniqueness of `Component ID` |
| Re-import same CSV after adding `Custom Observation` to a row | 0 created, 0 updated, 149 skipped; the extra property and the note id survive |
| Portable backup -> serialize -> parse -> verify -> restore into an empty vault | SHA-256 verified; **232 of 232 notes identical** (id, title, content, parentId) |

Probe caveat: in a first run the relation URLs were percent-encoded (`Cerwin-Vega-CVA-118-%28CVA-118X%29-...`). `parseRelationCell` then failed on titles containing parentheses, and the single-valued `Model` columns fell back to **select** holding the raw `Title (url)` text. Notion normally writes plain slugs, so this is an edge case, but it is a real inference gap (see row 11).

## 2. Parity scorecard

Updated 2026-12-23 for release 1.6.0. Status key: **Pass** = works on `main` with test evidence. **Partial** = some of the workflow works, with a named gap. **Fail** = not present on `main`.

| # | Workflow | Status | Evidence on `main` | Gap | Lands in |
|---|---|---|---|---|---|
| 1 | Schema properties: wide 72-property schema | **Pass** | `test/collections.test.mjs`, `test/collection-engine.test.mjs` and the property editor; twenty property types in the editor or kept from import | Place stays text; CSV import infers types (row 11) | done |
| 2 | Table view | **Pass** | Sprint 1 table; `collections-table.spec.mjs` | none for basic table | done |
| 3 | Board view | **Pass** | `DB \| Grokbots: ... By Lifecycle board`; Q-006 lanes test | Board grouping choice is per view (`view_group`) | done |
| 4 | List view | **Pass** | `collections-views.spec.mjs` List rows | none | Q-007 done |
| 5 | Gallery view (cover and properties) | **Partial** | `collections-views.spec.mjs` checks cover from the note banner and cards | Cover comes from the note banner only; no files/cover property | Q-008 / Q-014 |
| 6 | Calendar view (any date property) | **Pass** | `collections-views.spec.mjs` month navigation and unscheduled count; `view_date` | none | Q-007 done |
| 7 | Timeline view (date range) | **Pass** | `collections-views.spec.mjs` Timeline rows; `date-range` properties; import keeps both ends (`parseNotionRange`, `test/equipment-roundtrip.test.mjs`) | none | Q-016 done |
| 8 | Six-view switching under 100 ms on 500 rows | **Pass** | `collections views: switching between all six views on 500 rows stays under 100 ms` (30-89 ms) | none | Q-007 done |
| 9 | Filters | **Pass** | `test/collections.test.mjs`: any and all groups, comparisons, `within`, relative dates, formula filters; `test/e2e/collections-depth.spec.mjs` saves an any-of group | none | Q-016 done |
| 10 | Sorts | **Pass** | same test: asc/desc, blanks last, numeric and checkbox ordering | none for single/multi sort | done |
| 11 | Local Notion CSV import | **Partial** | `CSV parser handles BOM...`, `importer infers schema types`, `import creates a collection + rows...`, wide Projects & Software CSV test; equipment probe above | Types are inferred, so CSV loses Notion's declared types: rollups/formulas arrive as text or number, status arrives as select unless the header is "Status", single-valued relations can fall back to select (probe caveat), comma lists such as Aliases stay text; date ranges lose the end | later Phase 3 / Q-014 |
| 12 | Local Notion Markdown import (page bodies) | **Partial** | `mention and Notion link rewriting to [[wikilinks]]...`; import test matches `.md` pages by 32-hex id then title, warns on unmatched pages | Only `.md`/`.markdown` pages are read (`files.filter` on md); Notion HTML exports are ignored; the repeated `Key: value` property block under the title is dropped | later Phase 3 |
| 13 | Inline cell editing | **Pass** | `inline cell edits write the child frontmatter...`; `inline cell edit changes the row NFM frontmatter...`; table e2e | Rollup/formula/read-only columns cannot be edited (by design) | Q-005 done |
| 14 | Column resize | **Pass** | `column widths round-trip through view_column_widths and are clamped`; table e2e | none | Q-005 done |
| 15 | Column reorder | **Pass** | `column reorder...`, `reordered columns persist in view_columns...`; table e2e drag + Alt+arrows | Title stays first | Q-005 done |
| 16 | Virtualized large tables | **Pass** | `virtualization window math`; `500-row collection: filters, sorts and a saved view stay correct at scale` | none | Q-005 done |
| 17 | Board drag between groups | **Pass** | `Q-006 board lanes...`; `collections-board.spec.mjs` drag and Alt+Left/Right | none | Q-006 done |
| 18 | Saved views as notes | **Pass** | `saved views round-trip filters, sorts, grouping, visible columns`; views e2e saves and reloads a Timeline view | Views are child notes of the collection; fenced `nf-view` blocks inside any page are not supported | later Phase 3 |
| 19 | Groups (group Table/List/Gallery by a property) | **Pass** | `test/e2e/collections-depth.spec.mjs`: table grouped and folded, saved and reloaded; every view type draws groups | none | Q-008 done |
| 20 | Hidden properties | **Pass** | Properties menu, `view_hidden`; `test/e2e/collections-depth.spec.mjs` | none | Q-008 done |
| 21 | Per-view / collection templates | **Pass** | `noteforge_template` child notes and `view_template`; `test/e2e/collections-depth.spec.mjs` creates a row from the view's template | none | Q-008 done |
| 22 | Relations across collections | **Pass** | Picker, target collection, relations that point back, rename keeps them: `test/collection-engine.test.mjs`, `test/e2e/collections-depth.spec.mjs` | Links resolve by title, as everywhere in NoteForge; Notion ids stay in `notion_relations` | Q-009 done |
| 23 | Rollups | **Pass** | 22 aggregations, updated from the edge index: `test/collection-engine.test.mjs`, `test/e2e/collections-depth.spec.mjs` | none | Q-009 done |
| 24 | Formulas | **Pass** | `test/formula.test.mjs`: parsed and walked, no `eval`; Notion formulas are not translated and keep their imported value until one is written | none | Q-009 done |
| 25 | Structure Health | **Pass** | `test/structure-health.test.mjs`; `test/e2e/collections-depth.spec.mjs` fixes and undoes | none | Q-010 done |
| 26 | Chart block; manual sibling order | **Pass** | `test/note-order.test.mjs`; `test/e2e/collections-depth.spec.mjs` draws a live chart and reorders by drag and keyboard | none | Q-011 done |
| 27 | ID preservation | **Partial** | Import keeps `notion_id` per row and relation target ids; re-import matches by `notion_id` then title and keeps the NoteForge note id (probe); backup keeps note ids | Equipment IDs live as plain properties; Structure Health finds repeated ones; Markdown folder export writes no `noteforge_id` (0 of 4 files in probe) so identity depends on the local export mapping; block IDs are Phase 2 | Q-014 |
| 28 | Sources / links | **Partial** | `notion_source` records the CSV or Markdown file; URL columns validated as http(s); body links to Notion pages become wikilinks | No source/derived marker per field, no evidence scope (ECP-1.0 wants claim vs observation kept apart); source records are ordinary rows | Q-014 (source vs derived) |
| 29 | Portable backup and restore | **Pass** | Equipment probe: backup verified, restored into an empty vault, 232/232 notes identical including parent links; `test/backup.test.mjs` covers the backup boundary | none; `test/equipment-roundtrip.test.mjs` is the checked-in round trip | done |
| 30 | Markdown folder export and re-import | **Partial** | `exportVaultToDir` writes each note's content (frontmatter included) as `<title>.md` | Flat export: parent/child structure is not written, and no `noteforge_id`, so collection membership and identity are not portable through the folder export alone | Q-014 |
| 31 | Unknown-field preservation (ECP-1.0) | **Pass** | Probe: a property outside the schema survived re-import unchanged | none observed | done |
| 32 | Unknown / reported / inferred kept distinct (ECP-1.0) | **Partial** | `Confidence` imports as a select with its values (Documented, Reported, ...) | Nothing stops an edit or import from strengthening a value; no per-field evidence | later |

### Totals

- 32 rows: **25 Pass, 7 Partial, 0 Fail** on 2026-12-23 (14, 13 and 5 on 2026-12-22).

## 3. What is still partial

- Gallery covers come only from the note banner (row 5).
- CSV import infers types instead of reading Notion's own, and HTML exports are not read (rows 11, 12).
- The folder export writes neither parents nor `noteforge_id`, so membership and identity need a backup or JSON export (rows 27, 30).
- Sources and evidence levels are ordinary values, with nothing that stops an edit from strengthening one (rows 28, 32).

None of these is queued yet.

## 4. Reproducing the equipment probe

The probe ran from `/tmp` against this checkout with an in-memory storage backend. It reads the local catalogs, builds the three CSVs, calls `importNotionDatabase`, `collectionMembers`, `groupRows`, `applyView`, then `createBackup` -> `serializeBackup` -> `verifyBackup` -> `createRestorePreview` -> `replaceVault` into a fresh database, and compares id, title, content and parentId. It adds no files or dependencies to the repo.
