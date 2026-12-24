# Changelog

All notable changes to NoteForge are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions are git tags
on `main` and the live surfaces (systembydave.com/noteforge, the GitHub Pages
mirror) carry the deployed commit in `<meta name="noteforge-build">`.

## [Unreleased]

## [1.8.0] - 2026-12-24

### Added
- Blocks inside blocks. Lists, quotes, callouts, toggles and columns hold any other
  block, as deep as you like. Tab puts a block under the list item above it, and
  Shift+Tab takes it out. ([Rules](docs/spec/nfm.md))
- Columns, from the slash menu or by dropping a block at the left or right edge of
  another.
- Math blocks, drawn while you type. NoteForge draws them with its own code.
- Bookmarks: a link shown with its title, a description and the site.
- Synced blocks. "Copy as synced block" shows the same block in other places, and Edit
  on any of them changes the original.
- Comments on a block, with Ctrl/⌘+Shift+M or from the block menu. They are saved in
  the note and shown on their block.
- Several blocks can be dragged at once, and moved to another note from the block menu.
- "Copy link" works for several blocks.

### Changed
- Callouts and toggles are edited in place, with their type, title and fold.
- NoteForge reads and writes note properties with its own code instead of the `yaml`
  package, which frees about 24 KiB offline.

## [1.7.0] - 2026-12-24

### Added
- Formatting in place. The block being edited shows bold as bold; the Markdown
  markers appear only where the caret is.
- Format keys (Ctrl on Windows and Linux, ⌘ on a Mac): B bold, I italic,
  U underline, E code, Shift+S strikethrough, Shift+H highlight, Shift+K link.
- A toolbar over selected text with the same formats, a link field and the block
  actions. Alt+F10 moves into it from the keyboard.
- Selecting text over several blocks by dragging, or with Shift and the arrow keys.
  Typing, Enter, Delete, paste, cut, copy and formatting work on the whole selection.
- Ctrl/⌘+A twice selects every block. Ctrl/⌘+click adds a block to the selection,
  and Shift+arrow grows or shrinks it. Turn into, Duplicate and Move work on all of
  them.
- Ctrl/⌘+D duplicates a block, and Ctrl/⌘+Up or Down goes to the start or end of
  the note.
- `==highlight==` and `<u>underline</u>` show as such everywhere. ([Rules](docs/spec/nfm.md))
- Typing `@` opens the same note list as `[[`.
- Pasting an address over selected text makes it a link.

### Changed
- A block nobody edited is saved with exactly the bytes it had. Before, one edit
  could respace or renumber other blocks in the note.
- Copy and cut put Markdown and formatted text on the clipboard, and pasted Markdown
  becomes blocks.
- NoteForge renders Markdown with its own code instead of the `marked` package,
  which makes room offline for the new editor.

### Fixed
- One selected image, divider, date or table can be copied and cut.
- Option+Left and Right move by word on a Mac while typing instead of leaving the note.
- Undo puts the caret back where the change was.

## [1.6.0] - 2026-12-23

### Added
- A Collections section in the sidebar with a New button, "New collection" in the
  menu and the command palette, and Collection in the slash menu.
- Every view can group its rows, fold groups, hide properties, and start new rows
  from a template. Saved views keep all of it.
- Relations with a picker, relations that point back, 22 kinds of rollup, and
  formulas. They update by themselves and are never stored. The formula language
  cannot run code. ([Format and function list](docs/spec/collections.md))
- Properties can be added, renamed, retyped, reordered and removed from the view.
  Renaming one also updates the formulas, filters and views that use it.
- Filters with any-of and all-of groups, comparisons, relative dates such as
  "next 7 days", and formulas.
- Structure Health lists rows without properties, values that do not fit, links to
  missing notes, repeated IDs and notes without a parent. One press fixes one or
  all, with Undo.
- A chart block draws bars or a line from a collection view and stays current.
- Manual sort: drag a note between two others, or press Alt+Shift+Up or Down.
- Import and export of Obsidian Bases (.base) files.

### Changed
- Notion import keeps both ends of a date range.
- Dialogs that open on demand download as one file per group, which saves about
  11 KiB offline. The offline limit rose from 290 KiB to 312 KiB to hold
  Collections (approved 2026-12-23).
- A view keeps its scroll position when a row changes.

### Fixed
- Renaming a note now also updates relations to it in other notes' properties.
- A relation to a title with quotation marks in it now finds its note.
- Board, list and gallery views of 500 pages with computed properties open in
  under 100 ms.

## [1.5.0] - 2026-12-23

### Added
- Notes can be stored as blocks with permanent IDs and typed properties
  (schema v7). The Markdown of every note stays byte for byte the same. A new
  vault starts this way. An existing vault shows an offer: "Back up and update"
  downloads a verified backup first, then converts every note or none.
  ([Record model](docs/architecture/record_model_v7.md))
- "Rebuild links and backlinks" in the command palette rereads every note and
  says how many links were out of date.
- Collections gained List, Gallery, Calendar and Timeline views, column resize
  and reorder in tables, and moving board cards by drag or Alt+Left and
  Alt+Right. These went live on 2026-12-22.

### Changed
- Portable backups of an updated vault keep block IDs. Backups from earlier
  versions still restore.
- The build needs Chrome 94, Firefox 93 or Safari 16.4.
- An older NoteForge opens an updated vault in its read-only recovery screen.

## [1.4.0] - 2026-12-20

### Added
- Collections (Sprint 1 checkpoint): notes can form a collection shown as a
  table or a board, with saved views. Open it from the command palette with
  "Open collections".
- "Import Notion database (CSV)" in the command palette turns a Notion database
  export (CSV, plus optional Markdown pages) into a collection: one note per
  row, the row's properties in frontmatter, and Notion links rewritten as
  wikilinks. The import runs in the browser; nothing is uploaded.
- All Collections code loads on first use, so the app shell does not grow. The
  offline precache budget rose from 275 KiB to 290 KiB to hold it (approved
  2026-12-20).

### Fixed
- Activating a menu item that opens a lazy feature (Backup, Palette, Settings)
  returns focus to the visible menu button instead of leaving it on the hidden
  item, with a regression test for the WebKit focus flake (#48).

### Security
- Vite 8.3.5 to 8.3.7 for its security fix (#58). `package.json` now requires
  at least 8.3.7 so a fresh install cannot resolve the vulnerable range.

### Changed
- `actions/setup-node` 7.1.0 to 7.2.0 in both workflows (#56).
- `@axe-core/playwright` and `axe-core` 4.14.0 to 4.14.1.
- Dependabot no longer proposes Playwright 1.65 or later. Firefox crashes in
  the durability suite on 1.65.1 and 1.65.2 (`Page crashed` during the axe
  check in `conflict-recovery.spec.mjs`), so Playwright stays at 1.64.1 until
  a release passes the full suite. Remove the ignore rule to retry.
- DOMPurify stays at 3.5.0, which carries the December security fixes.
  3.5.1 and 3.5.2 are bug-fix releases that put the shell 0.5 KiB over its
  98 KiB budget (98.5 KiB measured on 2026-12-20), so they wait for a shell
  size reduction or an approved budget change.
- Vite 8.3.7 to 8.4.4 and Biome 2.6.9 to 2.6.11, taken from Dependabot
  PR 61. marked stays at 18.1.0: 18.4.2 with Vite 8.4.4 measured the shell at
  102.1 KiB against its 98 KiB budget. Lucide icons stay at 1.82.0: a newer
  set needs a regenerated icon sprite and new screenshot baselines.
- Agent rules (`AGENTS.md`) point at the ops-hub rulebook URL and state the
  delivery rule: push to `main` when CI is green, no open pull requests.

## [1.3.0] - 2026-12-06

### Changed
- One description everywhere: "Private, offline Markdown notes with linked
  pages. No account, and your notes stay in your browser." The page title,
  search and share descriptions, the install manifest and newly loaded Welcome
  sample notes now say the same thing. Existing notes are not changed.
- Link previews use a PNG share image (`og-image.png`, 1200 by 630); most chat
  apps and social sites do not show SVG previews.
- The GitHub Pages mirror shows a one-time notice that its notes are separate
  from systembydave.com/noteforge, with Export JSON and Import JSON as the way
  to move them. The notice never appears on the main site.
- The app hides itself when another page puts it in a frame. Both hosts are
  GitHub Pages, which cannot send a `frame-ancestors` header.
- The sitemap no longer carries a hand-written `lastmod` date that went stale.
- Corrected the CSP comment in `vite.config.js`: remote images in notes do load
  from their servers, so opening such a note is visible to that server.
- The `visual-baselines` workflow now commits regenerated screenshot baselines
  back to the branch it ran on (never `main`), so an intended UI change no
  longer needs the artifact downloaded and copied by hand.

### Component clarity

- Grouped rail utilities with keyboard-visible labels, a compact hosted breadcrumb,
  and one desktop row for tabs and workspace actions.
- Added accessible Tab actions and Note actions menus; context highlighting now
  means the panel is open. Selected tabs remain distinct from keyboard focus.
- Simplified search help, empty saved views, counts, sorting, tag filters and
  explicit bulk selection. Existing notes and drafts are preserved.
- Removed the repeated heading from newly loaded Project Ideas sample notes only.


### Fixed
- Import JSON no longer stores a numeric or otherwise non-text title or tag.
  Numbers become text and other values are dropped, so search and tag filters
  keep working after importing a hand-edited or third-party file.
- The service worker keeps only the app's start page as the offline launch page.
  Opening another file in the app's folder (an icon, the sitemap) can no longer
  replace it.
- Inline `style` attributes in note content are no longer rendered. A note could
  use one to cover the whole app or load a remote image through CSS. The note's
  text and source are unchanged; only the inline styling is not applied.
- Optional feature failures now have accessible loading, cancellation and bounded
  recovery. Dismissed or superseded openings cannot appear later or steal focus.
- Concurrent openings reuse feature loads and singleton dialogs. Explicit Quick
  Capture payloads survive cancellation without changing their destination.
- Essential Properties, Capture, Palette and Backup styles ship with the shell;
  failed optional stylesheets require a safe reload instead of opening unstyled.
- Save and reload waits for durable writes; draft export remains available when
  saving fails. Feature JavaScript stays lazy and all size caps are unchanged.

### Added
- Each note now saves on its own with a version check in one IndexedDB transaction, so edits to different notes in different windows both survive, and a stale save of the same note is kept as a draft to review instead of overwriting the newer version. Rename, bulk and other previewed changes are rejected if anything they depend on changed after the preview.
- **Changes need review** compares a kept draft with the saved note and offers keep the saved version, save the draft as a copy, or replace the saved version, without overwriting anything automatically.
- Upgrading from an earlier NoteForge happens automatically on first open. The saved notes, settings and schema are copied exactly and left untouched, with a copy of both original stores kept for recovery. A notice asks you to close tabs opened before the update; anything an older tab saves afterwards appears under **Changes need review**, labelled as saved in an older NoteForge window. Two older tabs can still overwrite each other before NoteForge notices, as they always could; the last version they saved is kept. Older tabs' deletions are never applied for you and their settings are archived, not applied (NF-DUR-MIG-01 = C, Dave 2026-10-04).
- A read-only recovery reader opens when saved data cannot be read, uses an unsupported format, or IndexedDB is unavailable. It shows the saved notes and exports the original source, a verified backup where possible, and a complete storage archive, and it never writes.
- The note context panel can be collapsed from the panel button beside Properties. The editor reclaims the space, and the preference persists across notes, split panes, and reloads without interrupting edits.
- Design tokens (`src/styles/tokens.css`): primitive scales, semantic light and dark colors with text-on-accent and text-on-danger pairs, spacing, type, radius, elevation, motion, layers, and target sizes.
- In-app confirmation dialog and notices (`src/ui/dialogs.js`) in place of the browser's blocking `alert()` and `confirm()`; permanent deletes are styled as destructive and focus Cancel first.
- Undo for moving a note to Trash, in the notice that confirms it.
- Alt+Shift+M moves the focused workspace tab to the other pane.
- Labelled Close and Move buttons for the active workspace tab in the workspace toolbar, reachable by touch screen readers.
- App shell icon rail: sidebar toggle, search, Quick Capture, tasks, calendar, graph, theme, and settings in a left column; on phones the same rail is a bottom bar of 44 px targets.
- The notes sidebar collapses (rail button or Ctrl/⌘+\\) and resizes from 240 to 480 px by dragging or with the arrow keys; both are remembered.
- Wide editors show a context column beside the text with the outline, backlinks, and unlinked mentions; each editor decides by its own width, so split panes and phones keep one column.
- The More actions menu is grouped into Create, Views, Knowledge, Data, and App, with separators and a shortcut hint for Today's note. It works from the keyboard: arrow keys, Home, End, and first letters move between items; Escape closes it and returns focus to its button.
- The slash menu groups block types under Text, Lists, and Insert, with an icon for each. Screen readers hear it as a list of options controlled by the block being typed in, with the active option announced as it changes.
- Alt+Shift+↑ and Alt+Shift+↓ move the current block up or down, keeping the caret; the move can be undone.
- A block action menu opens from a block's drag handle or with Ctrl/⌘+/: Turn into…, Duplicate (without the block's link ID), Move up, Move down, and Delete, all keyboard-operable and undoable.
- The command palette groups results under Recent, Notes, Tags, Views, Commands, and Headings, with the best match's group first. Commands show their keyboard shortcut as keys, choosing a tag filters the note list by it, and on screens 1024 px and wider a preview of the highlighted note or command sits beside the list.
- On tablets (761–1023 px) the notes sidebar floats over the editor from the rail instead of squeezing it. It starts closed and closes after you pick a note, press Escape, or tap the editor; tablet toggles do not change the desktop collapse setting.
- Tasks, Calendar, Archive, and Trash open in the main area in place of the editor, as the graph does, instead of in dialogs. Their rail buttons show which view is active; pressing one again, Escape, Close, or opening a note returns to the editor. Global shortcuts keep working while they are shown.

### Changed
- First-paint and offline-cache budgets rise to 97 KiB and 275 KiB gzip for the durable-write and recovery code that must load before editing (NF-DUR-BUDGET-01 = A, Dave 2026-10-04).
- The mobile shell contains its top margin and uses the dynamic viewport height, preventing page overflow while panels keep their own scrolling.
- The note banner's picker, gradient presets and Reposition, and the command palette's command list, now load on demand instead of with the app, cutting first-paint JavaScript and CSS by 2,110 B gzip (82,352 to 80,242 B; shell budget held at 82 KiB). The picker starts loading when the pointer or focus reaches a banner, so Change, Reposition and Add banner still respond at once. New `banner` budget route (3 KiB); the `retrieval` budget rises to 29 KiB because it now carries the command list.
- Dialogs, the command palette, the More actions menu, and the slash menu fade in over 120–180 ms, and the phone sidebar slides on the same motion tokens; with reduced motion requested, they appear at once.
- Callout headers, the note tree's expand/collapse buttons, and the notice close button use icons instead of emoji and "▸", "▾", and "×" characters. The accessibility gate now also rejects those characters in controls, and it scans notices.
- Heading results in the command palette use heading icons instead of "H1"–"H6" text.
- The block gutter's insert and drag handles are icons with accessible names instead of "+" and "⋮⋮" characters.
- Every text and background color pair meets WCAG AA contrast in both themes; the accessibility gate reports zero violations and now fails on any.
- Moving a note to Trash no longer asks first (it is recoverable); emptying the Trash and permanent deletes still confirm.
- Workspace tab close and move buttons are 24 px targets and pointer-only; keyboard users close with Delete and move with Alt+Shift+M.

### Fixed
- Two windows saving different notes could lose one window's edit, and a rename could overwrite an edit saved while its safety copy was being made (torture-test findings F01 and F02).
- Notes saved only in the browser's localStorage fallback could keep NoteForge read only, and a fallback copy that differed from the main store could be left out of the upgrade (review findings R1, R2).
- A save made while an earlier save of the same note was in progress could make Quick Capture report failure although its text was saved (R6).
- Deferred banner actions are cancelled when leaving a note, and a failed picker load can be retried without reloading the app.
- A confirmation opened over another dialog left the dialog beneath it interactive, and one Escape closed both; dialogs now stack, only the topmost is interactive, and each Escape closes one.
- Global keyboard shortcuts no longer act behind an open confirmation.
- Destructive and primary buttons keep AA contrast on hover (the destructive hover measured 1.14:1).
- The "Add banner" control no longer fades below AA contrast.
- On phones the workspace toolbar fits on one row and the note title row keeps Properties, Pin, and Delete on screen.
- The More actions menu scrolls instead of running past the bottom of short screens, and its shortcut hints align to the right edge.
- In wide editors an empty note's body was 41 px wide and could not be clicked, and short notes were centered; the text column now fills its width.
- At 768 px the editor had 396 px beside the sidebar and clipped the note title.
- Closing a dialog whose trigger was hidden meanwhile (a closed menu or overlay) now returns focus to a visible control instead of the page.
- Arrowing through the slash menu past its visible height now scrolls the active option into view.

## [1.2.0] - 2026-09-27

Closes Phase 0 of the NoteForge 2 roadmap: every pull request now runs the lint,
format, type, unit, end-to-end, accessibility, screenshot, and size gates the
rewrite will be held to.

### Added
- Playwright Test suite (`playwright.config.mjs`, `test/e2e/`): the in-page feature suite and the eight end-to-end smokes as separate tests, one CI retry, traces and an HTML report for failures.
- A fixed, forward-running test clock (2026-09-16 11:00 America/New_York), so date fixtures and rendered times are identical on every machine.
- Accessibility gate: axe-core scans of 16 surfaces in both themes, held to a ratchet (`test/e2e/a11y-baseline.json`, 85 violating nodes, may only go down).
- Screenshot baselines of the shell, command palette, settings, and Trash in both themes at 390, 1440, and 2560 px, compared in the pinned Playwright container; the `Visual baselines` workflow regenerates them.
- Per-route gzip budgets (`test/bundle-budgets.json`): shell, editor, graph, recovery, retrieval, daily, properties, workspace, settings, and the offline precache, with a raise procedure and budget log in `docs/implementation/performance_budgets.md`.
- A `release` job that tags the deployed commit and publishes a GitHub Release whenever `package.json` names an untagged version.
- Architecture and process decision log (`docs/architecture/decisions.md`).

### Changed
- Sample notes are seeded in a fixed order with Welcome first, and the note list breaks equal timestamps by title, then id, so its order no longer changes between loads.
- The source tree is formatted by Biome; CI runs `biome ci`.
- `marked` 18, Vite 8 (Rolldown), `yaml` 2.9.1, Playwright 1.63.0, `actions/deploy-pages` 5.0.1. Rolldown's runtime and the YAML parser are split into their own chunks, so the Daily route does not load YAML.

### Removed
- `test/run-features.mjs` (replaced by Playwright Test) and the raw 257,180-byte initial-shell ceiling (replaced by per-route budgets).

### Fixed
- A race in the Phase 6 workspace check: pane scroll offsets were set before a tab close finished restoring the next tab's offset.

## [1.1.0] - 2026-09-26

Phase 0 of the NoteForge 2 roadmap: audit quick fixes, release safety, and the
gates the rewrite will be held to.

### Added
- Comprehensive audit and the ten-phase NoteForge 2 roadmap under `docs/audit/` and `docs/roadmap/`.
- Skip link, a real `.sr-only` utility, `aria-current="page"` on the active note row, and accessible names for the title, pin, and delete controls.
- Light theme default with a pre-paint theme boot script (no dark-mode flash), a theme toggle in the mobile bar, per-theme `theme-color`, and `color-scheme`.
- `<meta name="noteforge-build">` build stamp and a release dispatch that keeps the canonical systembydave.com copy in sync with `main`.
- `node --test` runner with a JUnit report and a case floor (`npm test`), Biome lint (`npm run lint`), and a `tsc --checkJs` per-file ratchet (`npm run typecheck`), all run in CI on Node 22 and 24.
- Golden corpus for `parse()`/`serialize()` and browser-rendered `renderMarkdown()` output (`test/golden/`).
- NFM (NoteForge Markdown) spec v1 with an executable conformance corpus (`docs/spec/nfm.md`, `test/fixtures/nfm/`).
- Dependabot configuration (grouped minor/patch, weekly), `.nvmrc`, and `engine-strict`.

### Changed
- Frontmatter aliases are the single alias authority; folder exports record their mappings for reconciliation.
- The initial-shell byte ceiling is computed from `dist/` instead of hand-recorded; command-palette and settings styles load with their lazy modules.
- `dompurify` 3.4.16.

### Fixed
- Forced-colors and high-contrast rules targeted a class that did not exist (`.note-item--active`); they now outline the real active row.
- Screen-reader announcements no longer grow the page below the 100vh shell.
- A newer push to `main` no longer cancels an in-flight `main` deployment.

## [1.0.0] - 2026-08-20

Integrated release of phases 0–7: durable local-first storage with migrations,
revision history and the backup center, link integrity and knowledge
navigation, retrieval lifecycle and bulk workflows, daily capture with tasks and
calendar, properties and precise block references, the multi-pane workspace,
web clipper, and Markdown-folder reconciliation. Safari compatibility recorded.

## Earlier (unversioned, July 2026)

Rename to NoteForge, deployment under `/noteforge`, graph export as SVG, whole
vault export to Obsidian-compatible Markdown, shareable note export, SEO metadata.
