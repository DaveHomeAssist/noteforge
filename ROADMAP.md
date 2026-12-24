# NoteForge 2 Roadmap

Owner: Dave Robertson
Last updated: 2026-12-24
Baseline: `b387f3a`
App version: 1.6.0
Numbering: Release 2.N is Phase N of the NoteForge 2 plan; shipped app versions are the git tags
Scope and requirements: [NoteForge 2 phased plan](docs/roadmap/NOTEFORGE_2_ROADMAP.md)
Claimable work: [QUEUE.md](QUEUE.md)
Earlier program: [shipped history](docs/roadmap/SHIPPED_HISTORY.md)

<!-- After editing this file run: python3 -I tools/roadmap/scripts/embed.py (rebuilds docs/roadmap/index.html and roadmap.json). -->

## Vision

Notion's block model, Obsidian's ownership and Linear's polish in one local-first workspace.

The confirmed long term target (Dave, 2026-10-17) is to support the database workflows he depends on in Notion today, without giving up local ownership, Markdown portability or recovery.

### Facts

- Live: [systembydave.com/noteforge](https://systembydave.com/noteforge/)
- Copy: [GitHub Pages mirror](https://davehomeassist.github.io/noteforge/)
- Notion parity: [25 pass, 7 partial, 0 fail](docs/roadmap/NOTION_WORKFLOW_PARITY_CHECKLIST.md)
- Startup shell: 77.0 of 98 KiB
- Offline precache: 308.7 of 312 KiB

### Advantages

- **One object model** — A page, a row, a task and a calendar item are the same thing seen through different views.
- **Plain-text authority** — Every structure has a documented Markdown and YAML form, so nothing is trapped in the app.
- **A real design system** — Tokens, icons, focus states and motion rules cover every surface in light and dark, from 390 px to ultrawide.

## Release 2.0: Foundation and release safety

status: 🟡
goal: Make the rewrite safe to start and keep the two live sites identical.
tag: v1.2.0

### Release safety

- [✅] **Accessibility and theme quick fixes** — Labels, skip link, light default and theme before first paint are in place. <!-- evidence: 2db5af1 b18407c docs/roadmap/sprints/2026-09-27_phase0_sprint3.md -->
- [✅] **Automated canonical sync** — Each main deploy dispatches a sync to systembydave.com, with a nightly drift check. <!-- evidence: docs/roadmap/sprints/2026-09-27_phase0_sprint3.md -->
- [✅] **Toolchain pins** — Node 22 is pinned and CI runs on Node 22 and 24. <!-- evidence: docs/roadmap/sprints/2026-09-26_phase0_sprint2.md -->
- [✅] **Static gates** — Biome and a type error ratchet run in CI before the tests. <!-- evidence: docs/roadmap/sprints/2026-09-27_phase0_sprint3.md -->
- [✅] **Browser test harness** — Playwright, axe and screenshot baselines run with a fixed clock. <!-- evidence: 00ab8f7 docs/roadmap/sprints/2026-09-27_phase0_sprint3.md -->
- [✅] **Golden corpus and NFM spec v1** — Today's parser behavior is frozen in executable form. <!-- evidence: docs/spec/nfm.md docs/roadmap/sprints/2026-09-26_phase0_sprint2.md -->
- [✅] **Budget policy v2** — Gzip budgets apply per route, with a raise procedure and a log. <!-- evidence: docs/implementation/performance_budgets.md -->
- [✅] **Release automation** — A version bump on main tags the commit and publishes a GitHub Release. <!-- evidence: 13455e2 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.2.0 -->

### Repository settings

- [🟣] **Branch protection on main** — Dave decides: the plan requires pull requests, while the current delivery rule is to push straight to main.
- [⚪️] **Dependabot alerts** — The alerts setting could not be read from this session.
- [🟣] **Leftover branch cleanup** — Dave decides: 8 branches remain besides main, tracked as Q-015 in the queue.

### Exit gate

- [✅] Every pull request runs all 7 gates: Biome, tsc, unit, Playwright, axe, visual and budget. <!-- evidence: docs/roadmap/sprints/2026-09-27_phase0_sprint3.md -->
- [✅] The v1.1.0 tag exists and points at the release commit. <!-- evidence: a8111b3 -->
- [🟡] Both live sites carry the same build stamp; on Dec 23 they read `15be0ab` and `bc8d0be`, which differ only in QUEUE.md.

## Release 2.1: Design system and app shell

status: 🟡
goal: Ship a new shell around the existing editor and data layer without changing storage.
tag: v1.3.0

### Shipped shell

- [🌐] **Design tokens** — Every text and background pair meets AA contrast in both themes. <!-- evidence: 8361ba3 c92875a https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **In-app dialogs and notices** — They replace the browser's alert and confirm, with undo for Trash. <!-- evidence: 0d95122 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Icon sprite** — Lucide icons replace emoji and glyphs in the interface. <!-- evidence: 6836dca 53cd1fd https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Icon rail and sidebar** — The sidebar collapses and resizes, and phones get a bottom bar. <!-- evidence: 05405ff https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Main-area views** — Tasks, Calendar, Archive and Trash are no longer modals. <!-- evidence: dd1f2ad f17b5d4 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Menus v2** — The slash, block action and More actions menus are grouped and work from the keyboard. <!-- evidence: 70845be 2c6198d dd42809 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Command palette v2** — Results are grouped, with key chips and a preview. <!-- evidence: d514f25 603415a https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Enter motion** — Dialogs and menus fade in over 120 to 180 ms and respect reduced motion. <!-- evidence: 185c5f3 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Context panel toggle** — The outline and backlinks column can be hidden, and the choice persists. <!-- evidence: 55f44a4 docs/implementation/context_panel.md -->
- [🌐] **Component clarity** — Rail, breadcrumb, tabs, note header and library controls are simplified. <!-- evidence: cf5a8de docs/implementation/component_clarity.md -->

### Open shell work

- [🔵] **Sidebar sections and ARIA tree** — Add Favorites, Recents, Collections, Views and Tags as sections with keyboard tree navigation.
- [🔵] **Page icon** — Add the one new note field this phase allows.
- [🔵] **Typography** — Self-host a variable interface font outside the initial shell.
- [🔵] **Field and Dialog primitives** — Replace the remaining one-off form and footer styles.
- [🔵] **Ultrawide layouts** — Open context by default at 1920 px and support three panes from 2560 px.
- [🔵] **Nested palette actions** — Let a result open its own list of actions.
- [🔵] **Reorder and drag motion** — Animate list reorder, block drag and the splitter.
- [🔵] **Density modes** — Add the two density settings to the tokens.

### Editor feedback, December 23

- [🔵] **Cut and copy a selected image** — Handle a single image, divider or date block ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 1).
- [🔵] **Paste or drop a banner image** — Accept an image on the banner and header ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 2).
- [🔵] **Right-click menu** — Offer block, image, banner and sidebar actions ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 3).
- [🔵] **Optional title rename prompt** — Add a setting to save a new title without the dialog ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 5).
- [🔵] **Keyboard shortcuts** — Add formatting keys and stop Option+arrow from leaving the note ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), part 2).

### Exit gate

- [🌐] axe reports zero violations across every scanned surface in both themes. <!-- evidence: test/e2e/a11y-baseline.json https://github.com/DaveHomeAssist/noteforge/actions/runs/51043063024 -->
- [🟣] Dave approves the visual baselines at 390, 768, 1440, 1920 and 2560 px in both themes.
- [🔵] Lighthouse accessibility and best practices both score at least 95; no Lighthouse run is recorded yet.

## Release 2.2: Record model, schema v7

status: 🌐
goal: Replace the Markdown string as the record with blocks and typed properties, keeping Markdown as a lossless projection.
tag: v1.5.0

### Decision

- [✅] **Order of Phase 2 and Phase 3** — Dave chose the record model next on December 23, ahead of more Collections work (Q-014). <!-- evidence: QUEUE.md -->
- [✅] **Moving live notes to v7** — Dave said on December 23 to complete the phase through deployment. Each vault converts only when its owner accepts the offer. <!-- evidence: docs/architecture/record_model_v7.md -->

### Record model

- [🌐] **Per-note storage keys** — Each note saves under its own versioned key in one transaction, shipped early with the durable-write repair. <!-- evidence: 1f98bf2 docs/implementation/durable_writes.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.3.0 -->
- [🌐] **Block records** — Every block of every type has a permanent ID that survives edits, moves and restores. <!-- evidence: e761bcf docs/architecture/record_model_v7.md -->
- [🌐] **Typed property records** — Twenty types, including date range, person and files, read from exactly the bytes in the frontmatter. <!-- evidence: e761bcf docs/architecture/record_model_v7.md -->
- [🌐] **Single edge index** — Links, embeds, parents and relations share one index with a rebuild command in the palette. <!-- evidence: e761bcf docs/architecture/record_model_v7.md -->
- [🌐] **NFM projection** — Records and Markdown convert both ways byte for byte. <!-- evidence: e761bcf docs/spec/nfm.md -->
- [🌐] **Typed settings record** — Each setting names its owner, the person or the vault, which prepares for spaces. <!-- evidence: e761bcf docs/architecture/record_model_v7.md -->
- [🌐] **Migration from v6 to v7** — One transaction behind a verified backup, with the old vault archived. <!-- evidence: e761bcf https://github.com/DaveHomeAssist/noteforge/actions/runs/51303414263 -->

### Left for later

- [🔵] **Remove the alias reconciler** — Aliases have one home in storage; the in-memory reconciler stays until schema v6 vaults are no longer edited.
- [🔵] **Sidebar tree on the edge index** — The tree still reads each note's parent directly because it renders before the index loads.

### Exit gate

- [🌐] The golden corpus stays 100% byte-identical on the new record model, with all 71 NFM cases and 1,000 generated notes. <!-- evidence: e761bcf https://github.com/DaveHomeAssist/noteforge/actions/runs/51303414263 -->
- [🌐] Saving one note in a 5,000-note vault takes under 20 ms on schema v7; the median save took 0.8 ms in Chromium, 1 ms in Firefox and 2 ms in WebKit, and the slowest took 6 ms. <!-- evidence: e761bcf https://github.com/DaveHomeAssist/noteforge/actions/runs/51303414263 -->
- [🌐] Backup and export both round-trip with zero differences, in every pairing of schema v6 and v7. <!-- evidence: e761bcf https://github.com/DaveHomeAssist/noteforge/actions/runs/51303414263 -->

## Release 2.3: Collections and views

status: 🌐
goal: Give Notion-class databases a home on plain files.
tag: v1.6.0

### Decision

- [✅] **Precache budget** — Dave approved raising the 290 KiB cap to 312 KiB on December 23, after 11 KiB of savings. About 10 KiB of what it counts is not stored offline. <!-- evidence: docs/implementation/performance_budgets.md -->

### Collections

- [🌐] **Collections with saved views** — Notes form a collection whose views are themselves notes. <!-- evidence: d1b1d7a https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.4.0 -->
- [🌐] **Notion CSV import** — A Notion database export becomes a collection in the browser. <!-- evidence: d1b1d7a https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.4.0 -->
- [🌐] **Table depth** — Columns resize and reorder, cells edit inline, and rows past 200 are virtualized. <!-- evidence: d5075f8 78411cf https://github.com/DaveHomeAssist/noteforge/actions/runs/51011447259 -->
- [🌐] **Board drag** — Cards move between lanes by drag or keyboard. <!-- evidence: feb6c54 95578df https://github.com/DaveHomeAssist/noteforge/actions/runs/51022081897 -->
- [🌐] **Six view types** — List, Gallery, Calendar and Timeline join Table and Board. <!-- evidence: 3adc829 https://github.com/DaveHomeAssist/noteforge/actions/runs/51030146013 -->
- [🌐] **Groups, hidden properties and templates** — Every view type has all three, and saved views keep them (Q-008). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Relations, rollups and formulas** — They are worked out when shown, update by themselves and are never stored (Q-009). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Structure Health panel** — Six kinds of problem, each with a one-press fix and Undo (Q-010). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Chart block and manual sibling order** — Bars or a line from a view, and siblings placed by drag or keyboard (Q-011). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Visible way into Collections** — A sidebar section, a menu entry and a slash command (Q-016; [feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 7). <!-- evidence: 0244c79 b265d40 https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Richer filters** — Any-of and all-of groups, comparisons, relative dates and formulas (Q-016). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Obsidian Bases adapter** — Views and formulas go to a .base file and back (Q-016). <!-- evidence: 0244c79 b265d40 docs/spec/collections.md https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.6.0 -->
- [🌐] **Changelog and release for the December 22 views** — Release 1.5.0 lists Q-005 to Q-007. <!-- evidence: https://github.com/DaveHomeAssist/noteforge/releases/tag/v1.5.0 -->

### Exit gate

- [🌐] Switching between six views on 500 pages takes under 100 ms; with relations, rollups and formulas shown, medians were 13 to 51 ms in the browser tests. <!-- evidence: 3adc829 b265d40 docs/roadmap/NOTION_WORKFLOW_PARITY_CHECKLIST.md -->
- [🌐] Relations and rollups update incrementally with zero manual refreshes. <!-- evidence: b265d40 https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 -->
- [🌐] Saved views survive backup, export and reload with zero loss. <!-- evidence: b265d40 https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 -->
- [🌐] An equipment record round trip keeps every ID, relation and unknown value. <!-- evidence: b265d40 https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 -->

## Release 2.4: Editor core

status: 🟡
goal: Add inline formatting and nested blocks on the Phase 2 record model.

### Decision

- [✅] **TipTap round-trip spike** — The report recommends against TipTap under the current budgets. <!-- evidence: bc8d0be docs/roadmap/TIPTAP_NFM_SPIKE_REPORT.md -->
- [✅] **Editor core choice** — Build on NoteForge's own block editor, with no outside editor components (Dave, 2026-12-24: "Keep mine"). <!-- evidence: docs/roadmap/NOTEFORGE_2_ROADMAP.md docs/roadmap/TIPTAP_NFM_SPIKE_REPORT.md -->

### Editing

- [🔵] **Inline marks** — Add bold, italic, code, highlight, link and underline in place.
- [🔵] **Nested blocks** — Let lists, quotes, callouts and toggles hold children.
- [🔵] **New blocks** — Add columns, math, bookmark cards and synced blocks.
- [🔵] **Format toolbar and multi-block drag** — Cover turn into, duplicate, move to page and copy link.
- [🔵] **Selection across blocks** — Select, type and format over several blocks at once ([feedback note](docs/roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md), item 6).
- [🔵] **Block comments** — Attach single-user notes to block IDs.

### Exit gate

- [🔵] The golden corpus stays 100% byte-identical after load, save and reload.
- [🔵] Typing p95 stays under 50 ms on the 5,000-note corpus.
- [🔵] The editor route stays at or under 120 KB gzip.

## Release 2.5: Work management

status: 🔵
goal: Plan and track a project entirely inside NoteForge.

### Tasks and projects

- [🔵] **Task pages** — Unify page tasks and inline checkboxes through one task index.
- [🔵] **Recurring tasks and reminders** — Create the next occurrence when a task is completed.
- [🔵] **Sprints, milestones and dependencies** — Build them as collections with a timeline.
- [🔵] **Dashboards and My work** — Compose pages from counts, progress and charts.
- [🔵] **View as of a date** — Use revisions to show past states and weekly changes.

### Exit gate

- [🔵] One project is planned and tracked with zero tasks kept outside NoteForge.
- [🔵] Today, Overdue and Upcoming match the task index with zero mismatches.

## Release 2.6: Spaces and knowledge management

status: 🔵
goal: Organize separate spaces and give pages a lifecycle.

### Spaces

- [🔵] **Multiple spaces** — Keep separate trees, views and settings behind a rail switcher.
- [🔵] **Page status** — Track draft, in review, verified and stale with a review date.
- [🔵] **Templates and vault kits** — Turn any page into a template and install kits such as PARA.
- [🔵] **Visual diff** — Compare revisions side by side in history.
- [🔵] **Publish a space** — Export a static site for read-only sharing.

### Exit gate

- [🔵] 2 spaces coexist with separate trees, views and settings.
- [🔵] A published export opens offline with zero broken links.

## Release 2.7: Search, AI and automation

status: 🔵
goal: Find and act on anything, with AI optional and on your own key.

### Search and actions

- [🔵] **Full-text index** — Add ranked, typo-tolerant search in a worker.
- [🔵] **Ask this space** — Answer from notes using Claude with your own key, or Ollama.
- [🔵] **Editor AI actions** — Summarize, rewrite, extract tasks and fill properties.
- [🔵] **Automations and forms** — Run logged, reversible actions on triggers.
- [🔵] **Command line tool** — Work over the exported folder.

### Exit gate

- [🔵] Search p95 stays under 100 ms on 5,000 pages.
- [🔵] Every AI feature works offline with Ollama.

## Release 2.8: Sync and collaboration

status: 🟤
goal: Use the same space on two devices, then with a second person, without giving up local-first.

### Optional bet

- [🟤] **Folder sync** — Deferred by plan until Phases 2, 4 and 6 are done.
- [🟤] **Self-hosted relay** — Deferred by plan; it is the first item with a running cost.
- [🟤] **Presence, shared comments and permissions** — Deferred by plan until the relay exists.

### Exit gate

- [🟤] Two browsers edit one page at the same time with zero lost characters.
- [🟤] A backup restores with zero servers involved.

## Release 2.9: Platform and ecosystem

status: 🔵
goal: Meet people where they already keep notes and let others extend the app.

### Platform

- [🔵] **Desktop app** — Use a real folder of Markdown files as the store.
- [🔵] **Mobile polish** — Improve the share sheet, install prompt and safe areas.
- [🔵] **Importers** — Bring in full Notion, Obsidian, Confluence and ClickUp exports.
- [🔵] **Exporters** — Produce PDF and Obsidian folders.
- [🔵] **Plugin API and theme packs** — Document it and ship 2 reference plugins.

### Exit gate

- [🔵] A full Notion export imports with every page, database and property intact.
- [🔵] The desktop build ships from CI with zero manual steps.

## Pillars

1. **Local-first** — No required backend, account or telemetry.
2. **Markdown is the portable authority** — New structure ships with a spec section and a round-trip corpus first.
3. **One object model** — Tasks and databases never get their own storage format.
4. **Design system first** — No surface ships without tokens, icons, focus states and both themes.
5. **Earned dependencies** — Add a library only where a mature core beats hand-rolled code.
6. **Tested and budgeted** — Size and speed limits are raised on purpose, by name.
7. **Releasable slices** — Every phase ships with migration, recovery and live proof.
8. **House rules are acceptance criteria** — WEB-1, WEB-2 and WEB-3 must pass.
