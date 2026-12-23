# NoteForge shipped history (the earlier ROADMAP.md)

Kept as written until 2026-12-23. Current status is in [ROADMAP.md](../../ROADMAP.md).

A phased plan for the next several rounds of features and upgrades. Each round is
a coherent theme that can ship on its own; ordering reflects dependencies and
risk, not a fixed schedule. Reprioritize freely — this is a guide, not a contract.

## Next program — NoteForge 2 (proposed 2026-09-25)

The 20-feature daily-driver program below is shipped. The next program is planned in
two documents:

- [Comprehensive audit, 2026-09-25](../audit/2026-09-25_comprehensive_audit.md) —
  verified state, capabilities, shortcomings (release, architecture, visual/UX,
  competitive, quality engineering), keep/replace decisions, and risk register.
- [NoteForge 2 roadmap and phased plan](NOTEFORGE_2_ROADMAP.md) — ten
  phases from release safety and a design system through a schema v7 record model,
  collections and views, a schema-based editor core, work management, spaces, search
  and AI, optional sync, and platform work.

Headline: strangler-fig rewrite behind the existing data layer. Phase 0 (release
safety, tooling, golden corpus, budget policy) starts first; the canonical deploy is
currently behind the mirror and needs automated sync.

## Where we are today

Local-first notes app currently using Vite and browser-loaded JS. Frameworks or
stronger architecture remain available when the product calls for them. Shipped:

- **Block editor** — paragraph, H1–H3, bulleted/numbered/to-do lists, quote, code,
  divider, date blocks; slash menu, markdown shortcuts, full keyboard model,
  undo/redo, drag-reorder, paste-explode.
- **Knowledge graph** — `[[wikilinks]]` + autocomplete, derived backlinks, a
  force-directed graph view.
- **Retrieval** — tags + tag filter, full-text search with highlighting.
- **Presentation** — dark/light theme, per-note banner covers (gradient / upload /
  URL), JSON export/import.
- **Durability** — IndexedDB persistence (with localStorage migration + fallback),
  a `schemaVersion` migration runner, soft-delete Trash (restore / purge), and a
  strict production Content-Security-Policy. *(Round 1 — shipped.)*
- **Architecture** — markdown is the source of truth (`blocks.js` parse/serialize);
  banner/tags/deletedAt are note metadata; pure data layer decoupled from the DOM
  renderer; async persistence behind a coalescing write queue.
- **Retrieval & organization** — command palette (`Ctrl/⌘+P`), fuzzy + scoped search,
  pin & sort, and note templates. *(Round 2 — shipped.)*
- **Editor depth** — image blocks (drop/paste/upload), callouts, tables, and block
  multi-select. *(Round 3 — shipped.)*
- **Reach & polish** — installable PWA + offline service worker, light/dark/system
  theme, a Settings panel (font/width/autosave/default-template), an off-canvas mobile
  sidebar, and an accessibility pass. *(Round 4 — shipped.)*
- **Deferred depth (now shipped)** — **nested notes** (parent/child outline in the
  sidebar with collapse, add-child, and drag-to-nest), a **first-class editable table**
  grid and **collapsible toggles** in the editor, and **performance** work (a
  virtualized note list + a node-budgeted graph for large vaults). *(Depth round — shipped.)*
- **Quality** — 425 Node checks (`npm test`) + 394 browser feature assertions,
  15 integrated recovery checks, 16 integrated Phase 2 checks, 17 integrated
  Phase 3 checks, 28 integrated Phase 4 checks, 14 integrated Phase 5 checks at
  390 px/200%-equivalent width, 18 integrated Phase 6 checks, 12 integrated
  Phase 7 cross-feature/scale/accessibility/security checks, and ten production/
  offline checks
  (`npm run test:browser`, headless via
  Playwright), gated in CI on pull requests
  and every main push; an
  adversarial-review workflow is part of the dev loop, and a recent audit pass fixed
  14 verified issues (round-trip corruption, keyboard/ARIA gaps, a silent-save-failure
  warning, and navigation dead-ends).

## Guiding principles (keep these as we grow)

1. **Local-first, own-your-data.** No mandatory backend; the DB is portable.
2. **Markdown stays the source of truth.** New content features must round-trip
   losslessly through `parse()`/`serialize()`; metadata lives on the note.
3. **Earn every dependency.** Stay vanilla unless a feature genuinely needs a
   library (e.g. a real WYSIWYG core) — and justify it.
4. **Tested + reviewed.** Every substantive change gets round-trip/feature tests,
   an adversarial review, and a visual check before it's "done."

## Daily-driver program (approved sequence)

The current product program keeps NoteForge local-first and offline while adding
20 daily-driver capabilities. Cloud sync, collaboration, mandatory accounts, and
background two-way folder sync remain excluded. The detailed acceptance contract
is in `docs/implementation/feature_acceptance_matrix.md`.

1. **Phase 0 — Baseline, contracts, and release controls. ✅** Schema-version-3
   preservation fixtures, architecture decisions, performance/storage budgets,
   and the two-repository release checklist.
2. **Phase 1 — Revision history and Backup Center. ✅** Durable post-save
   revisions; content-addressed retention/GC; restore and restore-as-copy safety;
   rolling local snapshots; storage/quota health; and complete SHA-256-verified,
   previewed portable backups now precede every later mutation feature.
3. **Phase 2 — Link integrity and knowledge navigation. ✅** Rename-safe links,
   aliases, outline, contextual backlinks, mentions, and back/forward/recents.
4. **Phase 3 — Retrieval, lifecycle, and bulk operations. ✅** Saved searches,
   Archive, find/replace, and ID-based bulk actions.
5. **Phase 4 — Daily workflow, capture, tasks, and calendar. ✅** Idempotent Daily
   notes, Quick Capture/share intake, `@due()` tasks, dashboard, and calendar.
6. **Phase 5 — Properties and precise references. ✅** Lossless YAML frontmatter,
   typed properties, block IDs/links, and bounded sanitized transclusion.
7. **Phase 6 — Multi-note and external research workflows. ✅** Tabs/two-pane
   workspace, bookmarklet clipper, and manual previewed folder reconciliation.
8. **Phase 7 — Integration hardening. ✅** Full migration corpus, 1,000-note
   performance, incremental derived indexes, accessibility, security, and
   cross-feature recovery scenarios.
9. **Phase 8 — Canonical release.** Exact-SHA mirror and System by Dave builds,
   provenance/hash parity, service-worker update proof, offline reload, and fresh
   desktop/390 px live verification.

Each phase ships only as a complete vertical slice with migrations, lossless
round trips, recovery, Node/browser/build/audit gates, accessibility proof, and
focused commit/provenance. Phase dependencies are intentional; quick wins do not
bypass the recovery and syntax contracts that make them safe.

---

## Round 1 — Foundations & durability ✅ *(shipped)*

*Theme: make the data layer safe and scalable before piling on features. Highest
technical risk, lowest user-visible flash — do it first.*

**All items below shipped:** IndexedDB behind `storage.js` (async, blob-friendly)
with lazy localStorage migration + fallback; `schemaVersion` + a pure migration
runner (`migrations.js`); soft-delete Trash (restore / delete-forever / empty,
with a menu badge); a strict production Content-Security-Policy (dev-permissive
for HMR, injected by `vite.config.js`); and CI (`.github/workflows/deploy.yml`) that
builds and runs both the Node and headless-browser suites on every push.

- **IndexedDB persistence** behind `storage.js`. `localStorage` caps at ~5 MB for
  the whole DB; banner uploads (data URLs) and a growing vault will hit that wall.
  Move to IndexedDB (async, ~hundreds of MB, blob-friendly). Keep the `storage`
  interface; add a one-time migration from `localStorage`.
- **Schema versioning + migrations.** Add a `schemaVersion` to the stored payload
  and a tiny migration runner, so future format changes are safe.
- **Data safety: trash + recovery.** Soft-delete (deleted notes go to a Trash with
  restore + purge) instead of the current hard `confirm()` delete. Guards against
  accidental loss of the only copy.
- **Content-Security-Policy** meta/header. Closes the residual "external `url()`
  fetch" surface the banner review flagged and hardens `data:`/`img` handling.
- **CI + automated browser tests.** GitHub Actions: `npm ci && npm run build &&
  npm test`, plus run `test/features.html` headlessly (Playwright or
  `chrome --headless`) so the 306 assertions gate every push instead of being
  run by hand.

**Done when:** notes + images persist in IndexedDB with a clean migration, deleting
is recoverable, and CI runs unit + browser tests green on every push.

---

## Round 2 — Organization & retrieval at scale ✅ *(mostly shipped)*

*Theme: the editor is strong, but finding and organizing many notes is still flat.*

**Shipped:** a **command palette** (`Ctrl/⌘+P`) blending fuzzy note-open, commands
(`>`), and heading jump (`#`); **ranked + scoped search** (`tag:`, `in:title`,
`has:banner`, `is:pinned`) with fuzzy highlighting; **pin** (float to top) and
**sort** (updated / created / title); and **templates** (daily / meeting / project).
**Nested notes** (originally deferred here) later shipped in the depth round: a
parent/child outline in the sidebar with collapse/expand (persisted), add-child, and
drag-to-nest — see below.

- **Command palette** (`Ctrl/⌘+P`) — fuzzy quick-open notes, jump to headings, and
  run actions (new note, toggle theme/graph, export…). Becomes the app's spine.
- **Search upgrades** — ranked/fuzzy results, scoped filters (`tag:`, `in:title`,
  `has:banner`), and a recent-notes list. Consider a lightweight index.
- **Note organization** — pin/favorite, sort options (updated/created/title/manual),
  and either nested notes (parent/child) or folders. Pick one model and commit.
- **Templates** — "New from template" (daily note, meeting, project) seeded from
  reusable markdown; ties in with the date block.

**Done when:** you can find any note in <2 keystrokes-worth of typing, pin/sort the
sidebar, and start a structured note from a template.

**Depends on:** nothing hard, but virtualized note list (Foundations track) helps if
the vault is large.

---

## Round 3 — Editor depth ✅ *(mostly shipped)*

*Theme: richer blocks, closing the gap with Notion/Obsidian for real documents.*

**Shipped:** block **images** (drop / paste / upload, downscaled, src-allowlisted,
serialized as `![alt](…)`); **callouts** (`> [!note]`-style boxes rendered from a
blockquote, so they stay plain markdown); and **block multi-select** (shift-click
range → delete / copy / cut as markdown). A **first-class editable table** grid
(edit cells in place, `Tab`/`Enter` navigation, ＋/－ Row & Col, header + per-column
alignment; parses to / serializes from a GFM table) and **collapsible toggles**
(`/toggle` → a `<details>` block, sanitized-allowlisted so it renders as a native
disclosure) landed in the follow-up depth round. **Still deferred:** the inline-WYSIWYG
stretch (would drive the ProseMirror/Milkdown fork below).

- **Inline & block images** — drop/paste an image into the body (reuses `image.js`
  downscaling); serialize as `![alt](data-or-url)`.
- **Callout / toggle (collapsible) blocks** — high-value Notion staples; serialize to
  a stable markdown convention (e.g. `> [!note]` callouts, `<details>` toggles).
- **First-class tables** — an editable table block instead of the current raw-block
  passthrough (add/remove rows & columns, tab navigation).
- **Block multi-select & clipboard** — shift-select ranges, copy/cut/paste blocks,
  duplicate; improves on today's single-block model.
- **Stretch: inline WYSIWYG marks** — bold-as-you-type etc. This is the one feature
  that may justify adopting a ProseMirror/Milkdown core (see Strategic forks). Only
  take it on if users ask; the hybrid raw/rendered model is deliberate.

**Done when:** images, callouts/toggles, and editable tables round-trip losslessly and
feel native in the block flow.

**Depends on:** Round 1 IndexedDB (inline images make the storage ceiling urgent).

---

## Round 4 — Reach & polish ✅ *(shipped)*

*Theme: meet users where they are — installable, mobile, accessible, configurable.*

**Shipped:** an installable **PWA** (web manifest + a runtime-caching **service
worker** for offline launch, registered in production only); a **Settings** panel
(theme light/dark/**system**, editor font size & width, autosave delay, default
new-note template); an **off-canvas mobile sidebar** with a toggle + backdrop; and an
**accessibility pass** (visible focus rings, ARIA-labelled icon controls, a
keyboard-navigable graph, focus-trapped/inert modals, `prefers-reduced-motion`).
*Note:* the icon ships as SVG (add rasterized PNGs if a store/older target needs them);
"theme scheduling" landed as **System** (follows the OS) rather than a night timer.

- **PWA** — web app manifest + service worker for offline install and launch. Natural
  fit for a local-first app.
- **Mobile** — a sidebar toggle (the overlay exists but has no open button on small
  screens), touch-friendly drag/reposition, and responsive editor width.
- **Accessibility pass** — ARIA roles for the block canvas/menus, keyboard-only menu
  and graph navigation, focus management across re-renders, visible focus rings.
- **Settings panel** — editor font size & width, autosave interval, theme scheduling
  (auto dark at night), default new-note template. (`config` already persists; give
  it a UI.)

**Done when:** the app installs offline, is usable one-handed on a phone, passes a
keyboard-only + screen-reader smoke test, and exposes real preferences.

---

## Round 5 — Sync & sharing (the big bet)

*Theme: multi-device and collaboration. Largest scope; only if the trajectory calls
for it (see Strategic forks). Keep local-first intact.*

- **File System Access API** — ✅ *first slice shipped:* **Save all notes to a folder**
  (command palette, Chromium) writes every live note as an Obsidian-compatible `.md`
  file (title-named, spaces preserved so `[[wikilinks]]` resolve, collisions de-duped).
  Still open: reading a folder back in and **two-way sync** to the on-disk copy (the
  bigger lift, and the stepping stone to any real sync).
- **Cloud sync / git** — optional: push/pull to a git remote or a sync service; define
  a conflict strategy (last-write-wins → CRDT if real-time is ever needed).
- **Publish / share** — ✅ *shipped:* a note exports to a **self-contained, read-only
  HTML page** (rendered + inline-styled, wikilinks flattened, no external assets) or to
  raw Markdown, and the **graph exports as a standalone SVG** (inlined styles) from its
  toolbar. Still open: true shareable *links* (needs hosting/sync below).

**Done when:** the same vault is editable on two devices without clobbering, and a
note can be shared as a link/file.

---

## Cross-cutting tracks (run continuously, not a "round")

- **Performance** — ✅ *shipped:* the note list **virtualizes** (windows fixed-height
  rows past ~80 notes); the graph **caps** a large vault to its most-connected nodes
  with a scaled iteration count (always keeping the open note) and **caches its force
  layout** — re-opening the graph or switching the active note reuses positions instead
  of recomputing the O(n²) layout. Still open: incremental relayout on partial graph
  changes (profile before optimizing).
- **Testing & tooling** — grow the feature suite alongside features; consider Vitest +
  jsdom for component logic; keep the adversarial-review step in the loop.
- **Docs** — keep `README.md` current; add short "how it works" notes for the block
  model and the storage/sync boundary.

## Strategic forks (decide before Rounds 3 & 5)

1. **Personal tool vs. shareable product.** Personal → prioritize Rounds 2–3 depth.
   Product → pull PWA/mobile/a11y (Round 4) and sharing (Round 5) forward.
2. **Stay local-only vs. add sync.** Sync is the difference between "great single-device
   app" and "daily driver everywhere." It's the heaviest lift — commit deliberately.
3. **Vanilla vs. an editor framework.** The block editor is intentionally hand-rolled.
   If inline WYSIWYG or collaborative editing becomes a must, that's the moment to
   evaluate ProseMirror/Milkdown — accepting a custom markdown serializer and a custom
   `[[wikilink]]` node as the cost.

## Suggested near-term sequence

~~`Rounds 1–4 + depth round`~~ ✅ → ~~`Phase 0 contracts`~~ ✅ →
~~`Phase 1 recovery`~~ ✅ → ~~`Phase 2 link integrity and navigation`~~ ✅
→ ~~`Phase 3 retrieval/lifecycle`~~ ✅ → ~~`Phase 4 daily workflow`~~ ✅
→ ~~`Phase 5 properties/references`~~ ✅ → ~~`Phase 6 workspace/reconciliation`~~ ✅
→ ~~`Phase 7 hardening`~~ ✅ → **`Phase 8 canonical release`**.
