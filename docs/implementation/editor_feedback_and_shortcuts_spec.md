# Editor feedback and keyboard shortcuts: code-grounded implementation spec

Source: Dave's seven editor notes and shortcut list (Dec 23, 2026), captured in
[EDITOR_FEEDBACK_AND_SHORTCUTS.md](../roadmap/EDITOR_FEEDBACK_AND_SHORTCUTS.md).
Grounded in `main` at `6be24be` (release 1.5.0, schema v7 record model). Docs only: no `src/` or
`dist/` change. Every `file:line` below was read on that commit; line numbers move when code changes.

Status: proposal. Nothing here is built. WP1–WP4 add bytes to the offline precache, which had
**1,049 B** of headroom on this commit (see [Budget](#budget-impact)).

## Contents

- [Verified codebase map](#verified-codebase-map)
- [Runtime findings](#runtime-findings-chromium-dev-server)
- [Work packages](#work-packages)
- [WP1 Shortcut conflict fix and core keybindings](#wp1--shortcut-conflict-fix--core-macnotion-keybindings)
- [WP2 Quick editor and discoverability wins](#wp2--quick-editor--discoverability-wins)
- [WP3 Right-click context menu](#wp3--right-click-context-menu)
- [WP4 Multi-column blocks and cross-block editing](#wp4--multi-column-blocks--cross-block-editing)
- [Budget impact](#budget-impact)
- [Decisions needed](#decisions-needed)

## Verified codebase map

### Global shortcuts — `src/app/main.js`

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| 1782–1846 | `App#wireShortcuts()` | One `document` `keydown` listener (bubble phase). `const mod = e.ctrlKey \|\| e.metaKey` (1784). |
| 1786–1792 | `⌘/Ctrl+P` | `preventDefault()`, toggles the command palette; returns early if another modal is open. Runs before the modal gate. |
| 1795 | `this.#anyModalOpen()` | While any modal is open every later shortcut is skipped. `#anyModalOpen` (475–489) also covers `document.documentElement[data-modal-open]` (set by `src/components/modal.js:33`). |
| 1796–1801 | `Ctrl+PageUp` / `Ctrl+PageDown` | Cycle tabs in the active pane (`this.workspace.cycle`). |
| 1802–1804 | `mod+N` | `newNote()`. Does not exclude Shift. |
| 1805–1807 | `mod+Shift+D` | `openDailyNote()`. |
| 1808–1810 | `mod+Shift+C` | Quick Capture. |
| 1811–1813 | `mod+\` | Sidebar collapse, desktop only (`!this.mobileMql.matches`). |
| 1814–1816 | `mod+K` | `#focusSearch()` (sidebar search). |
| 1817–1819 | `mod+F` | `#showFindReplace('current')`. |
| 1820–1822 | `mod+S` | `preventDefault()` only (autosave). |
| 1823–1824 | `mod+G` | `toggleGraph()`. |
| 1825–1830 | `e.altKey && e.key === 'ArrowLeft' / 'ArrowRight'` | `preventDefault()`, `goBack()` / `goForward()`. **Does not check `shiftKey`, `metaKey`/`ctrlKey`, or whether focus is in an editable field**, and does not call `stopPropagation`. |
| 1831–1844 | `Escape` | Closes the app menu, leaves sidebar selection mode, closes the sidebar/overlay, or leaves a non-editor view. |
| 378–386, 388–396 | `goBack()`, `goForward()` | Flush drafts, read `this.#ensureNavigation()` (`src/utils/navigation.js:21,36`), `openNote(id, { origin, replay: true })`. Also wired to the nav buttons (1618–1620). |
| 1490–1492 | `toast(message, options)` | Lazy `src/ui/dialogs.js` toast; used for the Trash Undo notice (1467–1474). |

Note Back/Forward labels: `src/app/palette-commands.js:61–76` (`back`, `forward`) show `keys: ['Alt', '←']` / `['Alt', '→']`. The theme command (85–91) calls `app.theme.toggle()`.

Other `keydown` listeners that interact with `Alt+←/→`:

| Lines | Where | Current behaviour |
| --- | --- | --- |
| `src/components/workspace-view.js:513–528` | Focused tab (`[role="tab"]`) + `Alt+Shift+←/→` | Reorders the tab, `preventDefault()` only; the event bubbles to the global handler, which also runs Back/Forward because it ignores Shift. |
| `src/components/workspace-view.js:546–548` | Focused tab + `Alt+Shift+M` | Moves the tab to the other pane. |
| `src/components/collection-view.js:550–554` | Table header sort button `.cv__sort` + `Alt+←/→` | Reorders the column (`#reorder`), `preventDefault()` only; bubbles to the global handler. Title text: "Sort. Alt+Left/Alt+Right moves this column." (549). |
| `src/components/collection-view.js:1110–1118` | Board card + `Alt+←/→` | Moves the card to the neighbouring lane, `preventDefault()` only; bubbles to the global handler. |
| `src/components/block-editor.js:1300–1324` | `#onArrowPrev` / `#onArrowNext` | At a block edge, `←`/`↑` and `→`/`↓` move to the previous/next block. They do not check `altKey`, `metaKey` or `shiftKey`. |

There is no shortcut help or cheatsheet modal in `src/` or `index.html`. Shortcut hints live in the palette `keys` arrays, the app menu hints (`index.html:73,78,79`), the search hint `Ctrl/⌘ K` (`index.html:115`) and the block actions hints (`block-editor.js:1752–1757`).

### Block editor — `src/components/block-editor.js`

Architecture: one `contenteditable` `.blk` per block inside `.blk-row` (`#buildRow`, 469–503). The focused block shows raw Markdown as one flat text node; blurred blocks render through `renderMarkdown` (comment 1–4, `#fillContent` 538–587). Tables hold individually editable cells; `divider`, `date` and `image` are `contenteditable="false"` (`NONTEXT`, 20; 498).

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| 208 | `this.host.tabIndex = -1` | The `.editor__blocks` host is focusable so multi-select keys reach `#onKeydown`. |
| 219–222 | `focusedId`, `selectedId`, `selectedIds`, `_selectAnchor` | `selectedId` is the one selected non-text block; `selectedIds` is the Shift+click range. |
| 258–270 | `isEditing()` | True while focused, selected, multi-selected, composing, menu open, date picker, image busy or table editing; `editor.js` will not re-render then. |
| 838–855 | `#focusBlock(id, caret)` | For `NONTEXT` or table: sets `selectedId`, re-renders, `this.host.focus()`. For text blocks: enters raw mode and sets the caret. |
| 859–868 | `#caretOffset(content)` | Caret (selection end) offset as text length. There is no helper for selection start/end. |
| 870–882 | `#setCaret(content, offset)` | Collapsed caret only. |
| 891–919 | `#bind()` | `focusin`, `focusout`, `input`, `keydown` (896), `paste` (897), composition, `mousedown` (900), `click` (901), drag events. **No `copy`, `cut` or `contextmenu` listener.** |
| 921–942 | `#onFocusIn` | Focusing a text block clears `selectedId` and any multi-selection. |
| 1072–1140 | `#onKeydown(e)` | Order: open slash/link menu (`#menuKeydown`), multi-selection (`#multiSelectKeydown`, 1079), `mod+Z` undo, `mod+Y` / `mod+Shift+Z` redo, `mod+/` block actions (1094–1102), `selectedId` + Backspace/Delete → `#deleteBlock` (1105–1109). Then requires a `.blk[contenteditable="true"]` target (1111); `Alt+Shift+↑/↓` moves the block (1117–1119); Enter, Shift+Enter, Backspace, Delete, Tab, arrows. `mod+A`, `mod+B` and other mod keys fall through to the browser. |
| 1300–1324 | `#onArrowPrev`, `#onArrowNext` | Shift+↑/↓ at the first/last line moves the caret into the neighbouring block and drops the text selection. |
| 1366–1394 | `#onMouseDown` | Shift+click → `#selectRangeTo` (1372–1380). Click on a divider/date/image row sets `selectedId` and re-renders (1385–1393) **without focusing the host**. |
| 1435–1441 | `.blk-handle` click | Opens `#openBlockActions(block)`. |
| 1487–1515 | `#updateContextMenus` | `[[…` before the caret opens the `link` menu (1492–1499); `(^\|\s)/\w*` opens the `slash` menu outside code/raw (1503–1511). |
| 1520–1547 | `#openMenu(kind, …)` | `.blk-menu` listbox on `document.body`; combobox ARIA on the block. |
| 1549–1560 | `#slashItems`, `#linkItems` | Slash items filtered by label/key; link items are up to 8 titles from `getTitles()` (`this.db.allLinkNames()`, `editor.js:346`). |
| 1661–1679 | `#chooseMenu`, `kind === 'link'` | Replaces the `[[query` range with `[[Title]]`. |
| 1681–1739 | `#chooseMenu`, slash | Strips the `/token`, then applies `item.apply` (image picker, table, divider/date, or type change). |
| 28–134 | `SLASH_GROUPS`, `SLASH_ITEMS` | Text, Lists, Insert groups. No Database/Collection or Columns item. |
| 1743–1796 | `#openBlockActions(block)` | `.blk-actions` `role="menu"` on `document.body`: Turn into…, Duplicate, Move up/down (`Alt Shift ↑/↓`), Delete. Keyboard via `moveMenuFocus` (`src/ui/menu-nav.js:12`). |
| 1806–1840 | `#runBlockAction(action, id)` | Duplicate copies the block without its `^block-id` (1821–1828). |
| 1861–1868 | `#imageFileFrom(dt)` | First image file in a clipboard/drag `DataTransfer`. |
| 1908–1919 | `#insertImageFromFile` | `fileToBannerDataURL(file)` then `#insertImageBlock`. |
| 1950–1997 | `#onPaste(e)` | Only acts when the target is inside an editable `.blk` (1951). Image file → image block; otherwise `text/plain`, multi-line text is parsed into blocks. |
| 2011–2059 | `#onDragOver`, `#onDrop` | External image file dropped on the canvas → image block. |
| 2069–2084 | `#selectRangeTo(id)` | Range from anchor (`_selectAnchor \|\| focusedId \|\| selectedId`) and focuses the host (2083). |
| 2086–2113 | `#multiSelectKeydown(e)` | Backspace/Delete, `mod+C`, `mod+X` (copy Markdown through `navigator.clipboard.writeText`, 2120–2123), Escape. Any other non-modifier, non-arrow key clears the selection (2109–2112), including Enter and typing. |
| 2115–2118 | `#selectedMarkdown()` | `serialize()` of the chosen blocks. |
| 2157–2174 | `#snapshot()` | Undo step; every recorded change schedules autosave. |

Inline formatting: there is no wrap/unwrap helper anywhere in `src/`. The only `execCommand` is the table cell paste (`block-editor.js:700`). Formatting is Markdown text inside `block.text`.

Block links: `src/components/block-editor-phase5.js:29–51` (`decorateRow`) adds `.blk-copy-link`, which calls `editor.assignBlockId(block)` and copies `[[NoteTitle#^id]]`.

### Banner and header — `src/components/banner.js`, `banner-picker.js`, `editor.js`

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| `editor.js:249–254` | Template | `<div class="editor__banner">`, optional breadcrumb `<nav class="editor__breadcrumb">` (384–392), then `<div class="editor__bar">` with `input.editor__title`. |
| `editor.js:357–360` | `new BannerControl(...)` | `getBanner` reads `note.banner`; `onChange` → `#setBanner`. |
| `editor.js:508–514` | `#setBanner(id, banner)` | Flush autosave, `note.setBanner(banner)`, `db.saveNote(note)`. |
| `banner.js:93–136` | `BannerControl#render()` | No banner: `.banner-add` button ("Add banner") → `addRandomGradient`. Banner: `.banner.banner--gradient\|image` strip with `.banner__controls` (Change / Reposition / Remove). |
| `banner.js` | listeners | `pointerenter` and `focusin` preload the picker (72–73). No `paste`, `drop` or `contextmenu`. |
| `banner-picker.js:70–148` | `openPicker` | Gradients, "Upload an image…" (108–122, `fileToBannerDataURL`), image URL field (126–140, `^https?://`). Lazy chunk, loaded on hover/focus. |
| `src/utils/image.js:34–72` | `fileToBannerDataURL(file)` | Downscales to a JPEG data URL (max width 1600, ≤ 2,000,000 chars). |
| `src/core/note.js:27–39` | `normalizeBanner` | Accepts `gradient` (safe gradient) or `image` (`SAFE_IMAGE_RE`); position 0–100. |

Why a pasted image lands in the body: the banner and header never listen for `paste`, and they are not focusable, so `⌘V` goes to whatever has focus, normally a `.blk` in the body, where `#onPaste` (1950) turns an image file into an image block.

### Menus available for reuse

| Lines | Primitive |
| --- | --- |
| `block-editor.js:1743–1796` | `.blk-actions` floating `role="menu"`, positioned from an anchor rect, closed by outside `pointerdown`, Escape/Tab, resize/scroll (911–916). |
| `src/ui/menu-nav.js:12–29` | `moveMenuFocus(e, items)`: arrows, Home/End, first-letter jump. |
| `src/ui/action-menu.js:5–68` | `bindActionMenu(root)`: native `popover` menu tied to a `[data-action-menu]` trigger (note actions in `editor.js:260–265`, tab actions in `workspace-view.js:102–103`). |
| `src/components/note-list.js:335–347` | `.note-item` with `.note-item__main[data-open]`, `[data-add]` (new sub-note), `[data-pin]`. Click handling 351–372. |
| `src/app/main.js:428, 447, 1456` | `newChild(parentId)`, `togglePin(id)`, `deleteNote(id)` (Trash with Undo toast). |

There is no "Duplicate note" action anywhere in `src/` (only import conflict text mentions duplicates). No `contextmenu` listener exists in `src/` or `index.html`.

### Title rename — note 5

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| `editor.js:435–441` | title `change` | `proposed = value.trim() \|\| 'Untitled'`; if changed, `this.actions.requestRename(note.id, proposed)`, then `reflectTitle` resets the input to the stored title. |
| `editor.js:442–451` | title `keydown` | Enter blurs (fires `change`); Escape restores the stored title. |
| `editor.js:164–170` | `reflectTitle(id)` | Writes the stored title back into `.editor__title`. |
| `main.js:205` | `requestRename` action | `→ this.#showRename(id, title)`. |
| `main.js:755–766` | `#showRename` | Lazy-loads Link tools (`#ensureLinkTools`, 729–753) and opens `view.showRename`. |
| `main.js:740–743` | `onApplied` | After a rename, `openNote(result.note.id, { replay: true })`. |
| `link-tools-view.js:75–88` | `showRename` | Dialog titled "Rename note safely", Apply button "Apply rename". |
| `link-tools-view.js:215–235` | `#previewRename` | Shows inbound link count and affected notes. |
| `link-tools-view.js:244–289` | `#apply` | `links.applyRenamePlan(plan)`. |
| `src/core/link-operations.js` `planRename`, `applyRenamePlan` (123–132) | Safe rename | Old title kept as alias, inbound wikilinks rewritten, `pre_rename` safety revisions (`commitPlannedNotes(..., 'pre_rename', ...)`, 130). |

### Settings — note 5 and theme

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| `src/ui/settings.js:18–24` | `DEFAULT_SETTINGS` | `themeMode`, `fontScale`, `editorWidth`, `autosaveMs`, `defaultTemplate`. |
| `src/ui/settings.js:31–40` | `normalizeSettings(cfg)` | Returns only those five keys. |
| `src/components/settings-view.js:59–113` | `SettingsView#render()` | Five `<select>` rows built by `field()` (10–16). |
| `src/components/settings-view.js:115–127` | `#apply()` | `normalizeSettings({ ...this.db.config, … })` then `db.setConfig(clean)`. |
| `src/core/database.js:1107–1122` | `setConfig(patch)` | Merges the patch into `this.config`. |
| `src/core/settings-record.js:12–28` | `SETTINGS` | Schema v7 scopes: `app/` (themeMode, theme, fontScale, editorWidth, autosaveMs, sidebarCollapsed, sidebarWidth, contextCollapsed, showGraph) and `space/`. Unknown keys are kept under `space/` (33). |
| `src/ui/theme.js:62–65` | `Theme#toggle()` | Flips resolved light/dark and persists `themeMode`. `this.theme` is the app's instance. |

A new setting must be added to `DEFAULT_SETTINGS`, `normalizeSettings`, and `SETTINGS` (scope `app`), or it is dropped by `normalizeSettings` on the next Settings change or stored under the wrong scope.

### Collections — note 7

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| `src/app/phase5.js:68` | deferred install | `import('./collections.js').then((m) => m.installCollections())`. |
| `src/app/collections.js:73–81` | `renderSidebar()` | `if (!collections.length) { sidebar?.remove(); sidebar = null; return; }` — the sidebar section is removed when no collection exists. |
| `src/app/collections.js:82–106` | sidebar section | `section.saved-searches.cv-sidebar` inserted before `#tag-filter`; lists one `.cv-sidebar__item[data-cv-sidebar]` per collection. No create button. |
| `src/app/collections.js:39–51` | `openCollections`, `openForNote` | Opens the Collections main view. |
| `src/app/collections.js:53–67` | `openNotionImport` | Notion CSV import dialog. |
| `src/components/collection-view.js:371` | index empty state | "No collections yet. Import a Notion database CSV to create one." |
| `src/utils/collections.js:475–489` | `createCollection(db, { title, schema, defaults, parentId, body })` | Creates the collection parent note. **Only caller:** `src/utils/notion-import.js:363`. |
| `src/utils/collections.js:543`, `559` | `createView`, `starterViews` | Saved views; Notion import creates starter views (364). |
| `palette-commands.js:176–189` | `collections`, `notion-import` | "Open collections", "Import Notion database (CSV)". |
| `index.html:69–106` | `#menu-dropdown` | Groups Create, Views, Knowledge, Data, App. No Collections entry. |

### Markdown model and records — note 4

| Lines | Symbol | Current behaviour |
| --- | --- | --- |
| `src/utils/blocks.js:5–8` | block model | Flat `{ id, type, text, meta }`; no tree. Unknown constructs are kept verbatim in `raw` blocks. |
| `src/utils/blocks.js:36–51` | `RE` | Fence, `detailsOpen`, divider, date, image, heading, lists, quote, html, table separator. No container syntax. |
| `src/utils/blocks.js:170–190` | `<details>` branch | Nested toggles tracked by depth; stored as one `raw` block, serialized verbatim. |
| `src/utils/blocks.js:361–402` | `renderBlockToMd` | Canonical Markdown per type. |
| `src/core/note-record.js:162–185` | `parseRecord` | Schema v7 stores each parsed block; keeps `raw` when canonical output differs from the source bytes. |
| `docs/architecture/record_model_v7.md` "Blocks" | `parent` | "`parent` is reserved on blocks for Phase 4." Children are read from `indent` and order, not stored. |
| `docs/spec/nfm.md` §11, §17 | Toggles, round trip | `<details>` blocks are byte-preserved; invariants `serialize(parse(x))` fixed point and `parse(serialize(b))` deep-equals `b`. |
| `src/utils/markdown.js:109–114` | DOMPurify config | Adds `details`, `summary`, `aside`; `FORBID_ATTR: ['style']`. |
| `src/components/workspace-view.js:243–248` | `toggleSplit()` | Split view = two note panes side by side, not columns inside a note. |
| `test/fixtures/nfm/corpus.json` | corpus | `{ version, generatedBy, cases[] }`, generated by `build-corpus.mjs`; new syntax needs new generated cases. |

Phase 4 direction: `docs/roadmap/TIPTAP_NFM_SPIKE_REPORT.md` §4 recommends **no-go for TipTap** under current budgets and the byte-identical NFM requirement, and to "keep the current block editor and evolve it on the Phase 2 record model".

## Runtime findings (Chromium, dev server)

Checked in headless Chromium against `main` at `6be24be` with a throwaway script (not committed):

1. **Image selection loses keyboard focus.** After clicking an image block, the row is selected (`.blk-row--selected`), but `document.activeElement` was the sidebar `button.note-item__main` that opened the note, not the editor host. Pressing **Backspace** and **⌘/Ctrl+X** both left the image in place. So note 1 is wider than "cut is missing": with a real mouse click, even Backspace/Delete does not delete a clicked image, divider or date. The in-page checks in `test/features.html` ("image selectable by click", around 1142–1150) dispatch the keydown on `.blk-row`, which bubbles to the host, so they do not catch this.
2. **`Alt+←` navigates while typing.** Opened "Welcome", then "Markdown Cheatsheet", clicked into a body block, typed text, pressed `Alt+ArrowLeft`: the open note changed back to "Welcome".
3. **Title change opens the dialog.** Editing `.editor__title` and pressing Enter opened "Rename note safely"; the stored title stayed unchanged until Apply.
4. **Collections hidden when empty.** With no collections, `.cv-sidebar` is absent from the sidebar.

## Work packages

Sequenced by risk and dependency. WP1 removes the `Alt+←/→` clash that WP2–WP4 keyboard work would otherwise inherit. WP2 is independent of WP1 except for shared files. WP3 reuses WP1/WP2 actions (single-block copy/cut, banner paste). WP4 depends on the Phase 4 editor direction and the budget decision.

| WP | Scope | Feedback | Depends on |
| --- | --- | --- | --- |
| WP1 | Free `Alt+←/→`, `⌘[`/`⌘]`, formatting keys, block-selection keys, `@`, double `⌘A`, `⌘↑/↓`, `⇧⌘L` | Shortcut spec; note 6 Phase A | Budget |
| WP2 | Single-image cut/copy, banner paste/drop, title-confirm setting, Collections discoverability | Notes 1, 2, 5, 7 | Budget |
| WP3 | Right-click context menus | Note 3 | WP2 (image copy/cut, banner paste), budget |
| WP4 | Columns; true cross-block text selection/editing | Notes 4, 6 Phase B | Budget; Phase 4 editor decision; NFM syntax decision |

## WP1 — Shortcut conflict fix & core Mac/Notion keybindings

### WP1.1 Note Back / Forward on `⌘[` / `⌘]`

- `src/app/main.js:1825–1830`: replace the two `e.altKey && e.key === 'ArrowLeft'/'ArrowRight'` branches with `mod && !e.altKey && !e.shiftKey && e.key === '['` → `goBack()` and `']'` → `goForward()`.
- Match on `e.key`, not `e.code`: on some non-US layouts `[` needs AltGr (`ctrlKey+altKey`), which the `!e.altKey` guard excludes; keep the palette commands and nav buttons as the fallback.
- `src/app/palette-commands.js:65,73`: change hints to `['Ctrl/⌘', '[']` and `['Ctrl/⌘', ']']`.
- Effect: `Alt+←/→` and `Alt+Shift+←/→` reach the browser/OS again, restoring Mac `⌥←/→` word movement and `⇧⌥←/→` word selection, tab reorder (`workspace-view.js:513`), table column reorder (`collection-view.js:550`) and Board card moves (`collection-view.js:1110`).
- Windows/Linux: `Alt+←/→` is the browser's own Back/Forward. After this change it moves through browser history, which for a single-page app can leave NoteForge. If that is unwanted, a follow-up may map `Alt+←/→` to note Back/Forward only when focus is not in an editable element; decide with Dave.
- Browser caveats: Safari and Firefox on Mac use `⌘[` / `⌘]` for history back/forward; `preventDefault()` in the keydown handler stops that while NoteForge handles it. Chrome on Mac uses the same keys for history in some versions. Verify in all three engines.

### WP1.2 Editor keys — `src/components/block-editor.js` `#onKeydown` (1072)

Add before the `switch` at 1121, after the `mod+/` branch, and only when no slash/link menu is open:

| Key | Behaviour | Notes |
| --- | --- | --- |
| `mod+B`, `mod+I` | Wrap/unwrap selection with `**` / `*` | New helper in `src/utils/` (for example `inline-format.js`) taking `{ text, start, end, marker }` and returning new text and selection. Needs a selection-range reader beside `#caretOffset` (859) using `range.startContainer`. Toggle off when the selection is already wrapped or the markers sit just outside it. Empty selection inserts both markers and puts the caret between them. Skip in `code` blocks. One `#snapshot()` per toggle. |
| `mod+Shift+S` | `~~` | Same helper. |
| `mod+E` | `` ` `` | Same helper. Safari/Chrome on Mac use `⌘E` for "Use selection for find"; `preventDefault()` inside the editor. |
| `mod+Shift+K` | `[text](url)` or `[[text]]` | `⌘K` stays sidebar search (`main.js:1814`). Wrap selection as `[selection]()` with the caret inside `()`; decide Markdown link vs wikilink with Dave (wikilinks are NoteForge's link form). |
| `mod+D` | Duplicate current block, or all `selectedIds` | Reuse the duplicate logic in `#runBlockAction('duplicate')` (1821–1828), extended to a range; strip `blockId` on each copy. `preventDefault()` stops the browser bookmark dialog. Also handle it when `selectedId` (image/divider/date) is set and the host has focus (depends on WP2.1 focus fix). |
| `mod+ArrowUp` / `mod+ArrowDown` | Caret to start of first block / end of last block | Mac `⌘↑/↓`. On Windows/Linux `Ctrl+↑/↓` normally scrolls; overriding it inside the editor is acceptable but should be confirmed. In `code`/`raw`, only act at the block's own start/end. |
| `mod+A` (second press) | Select all blocks | If the current block's text is fully selected (or the block is empty), or a `selectedId` block is selected, set `selectedIds` to every block id and focus the host (as `#selectRangeTo` does, 2083). First press stays native. |
| `Shift+ArrowUp` / `Shift+ArrowDown` at block edge | Extend block selection | In `#onArrowPrev`/`#onArrowNext` (1300–1324): when `shiftKey` and the caret is on the first/last line, start a block selection anchored at the current block (plus `selectedId` blocks) and extend it by one block; focus the host. Further Shift+↑/↓ extend or shrink while `selectedIds` is active: handle in `#multiSelectKeydown` (2086), which currently lets arrows pass (2109). Plain arrows collapse the selection to the caret. |
| `mod+click` (and `mod+Shift+click`) | Toggle a block in the selection | In `#onMouseDown` (1366): `metaKey` on Mac, `ctrlKey` elsewhere; add/remove the row from `selectedIds`. Mac `Ctrl+click` is the system right-click; do not treat it as toggle on Mac. |
| `Enter` with `selectedIds` or `selectedId` | Edit the selected block | In `#multiSelectKeydown`, Enter currently clears the selection (2110–2112). Instead focus the first selected text block (`#focusBlock(id, 'end')`); for a `selectedId` image/divider do nothing, for a date open `#openDateEditor`. |
| `@` | Mention / link a note | In `#updateContextMenus` (1487): `(^\|\s)@([^\]\n]*)$` before the caret opens the existing `link` menu (`#openMenu('link', …)`), with the range covering `@query`. `#chooseMenu` for `link` (1669–1679) already replaces `m.range`, so it inserts `[[Title]]` in place of `@query`. Do not trigger inside email-like text (`x@y`) because of the `(^\|\s)` guard; do not trigger in `code`/`raw`. |

### WP1.3 Theme toggle `mod+Shift+L`

- `src/app/main.js` `#wireShortcuts`: add `mod && e.shiftKey && e.key.toLowerCase() === 'l'` → `this.theme.toggle()` (`src/ui/theme.js:62`). Add a `keys` hint to the palette `theme` command (`palette-commands.js:85–91`).

### WP1.4 Hints

No cheatsheet exists. Update the palette hints (WP1.1) and, if a shortcut list is wanted, add it as a palette command later. Do not add a new modal in WP1.

### WP1 verification

- `test/features.html` in-page checks: formatting wrap/unwrap/toggle for each marker; `@` opens the link menu and inserts `[[Title]]`; second `⌘A` selects all blocks; Shift+↓ at block end selects two blocks; `⌘D` duplicates; Enter on a selection focuses the first selected block.
- New Playwright spec `test/e2e/editor-shortcuts.spec.mjs` (add it to the `features` project `testMatch` in `playwright.config.mjs`): `Alt+ArrowLeft` while typing keeps the note and moves by word where the engine supports it; `ControlOrMeta+[` goes back and `]` forward; tab `Alt+Shift+Arrow` reorder does not navigate; `ControlOrMeta+Shift+L` flips `data-theme`.
- Existing `test/e2e/collections-table.spec.mjs:90` and `collections-board.spec.mjs:91–98` must still pass, and should additionally assert the open note did not change.
- Commands: `npm run check && npm run typecheck && npm test && npm run test:browser && npm run build && npm run test:budget`.

## WP2 — Quick editor & discoverability wins

### WP2.1 Note 1: copy/cut a single selected image, divider or date

- Focus fix (runtime finding 1): in `#onMouseDown` (1385–1393), after selecting a `NONTEXT` row and re-rendering, call `this.host.focus({ preventScroll: true })`, as `#focusBlock` already does (846). Without this, no key reaches `#onKeydown`.
- `#onKeydown` (after 1105–1109): when `this.selectedId` is set and `mod+C` / `mod+X` is pressed, copy `serialize([block])` (for an image `![alt](src)`) with `navigator.clipboard.writeText`, and on cut call `#deleteBlock(this.selectedId, true)` as one undo step.
- Clipboard limits: `navigator.clipboard.writeText` needs a secure context and permission; on failure announce through `announce()` (137) and, for cut, do not delete. Copying the image bitmap itself needs `navigator.clipboard.write` with `ClipboardItem`, which is not available everywhere; treat it as optional and keep Markdown text as the guaranteed payload.
- Also add `copy`/`cut` event listeners on the host for the same case, so Edit-menu copy works; `preventDefault()` and write `text/plain` into `e.clipboardData`.
- Paste of a copied image's Markdown already becomes an image block through the multi-line/parse path only when it contains a newline; a single-line `![alt](src)` pastes as text into the block. Decide whether a single-line image Markdown paste into an empty paragraph should become an image block.

### WP2.2 Note 2: paste or drop an image into the banner/header

- `src/components/banner.js`: make the banner host a paste/drop target. Because `.editor__banner` is not focusable, `⌘V` never targets it directly. Design:
  - `drop` / `dragover` on `this.host`: if `#imageFileFrom`-equivalent finds an image file, `preventDefault()`, downscale with `fileToBannerDataURL` (`src/utils/image.js:34`) and call `this.onChange({ type: 'image', value, position: 50 })`.
  - Paste: keep a "banner armed" state set by clicking/focusing the banner strip or the header area above the title (`.editor__banner`, `.editor__breadcrumb`), and handle `paste` at the editor container level in `src/components/editor.js` `#wire` (396) only while armed; otherwise paste keeps going to the body. Alternatively add an explicit **Paste image** button in the picker (`banner-picker.js:70–148`) that reads `navigator.clipboard.read()`; that needs clipboard-read permission and is not supported the same way in Firefox, so keep it as a secondary route.
  - Pasted text that is an `http(s)` image URL sets `{ type: 'image', value: url, position: 50 }`, the same rule as the URL field (`banner-picker.js:126–133`).
  - `normalizeBanner` (`src/core/note.js:27`) remains the validator on save.
- Stop propagation on a handled banner drop so the block editor's drop handler (`block-editor.js:2030`) does not also insert a body image.
- Storage: banners are note metadata saved by `Editor#setBanner` (`editor.js:508–514`), never `note.content`.

### WP2.3 Note 5: setting for the title-save confirmation

- New setting `confirmTitleRename`, boolean, default `true` (keeps today's behaviour).
  - `src/ui/settings.js`: add to `DEFAULT_SETTINGS` (18) and `normalizeSettings` (31).
  - `src/core/settings-record.js`: add `confirmTitleRename: { scope: 'app', valid: isFlag }` to `SETTINGS` (12).
  - `src/components/settings-view.js`: add a row "Ask before saving a title change" (On/Off) in `#render` (59) and read it in `#apply` (115). A checkbox or two-option select both fit; selects match the existing `field()` helper.
- `src/app/main.js` `requestRename` (205) / `#showRename` (755): if `normalizeSettings`-equivalent read says `confirmTitleRename === false`, run the same safe rename without the dialog: build `planRename(id, proposed)`, and if valid `applyRenamePlan(plan)`, then refresh as `onApplied` does (741). Link tools is lazy, so load `LinkOperations` through the same lazy path or a small lazy module to avoid growing the shell.
- If the plan is invalid (duplicate or ambiguous title), fall back to the dialog so the error is shown.
- Undo: show `this.toast('Renamed to “…”', { action: { label: 'Undo', run } })` (`main.js:1490`), as Trash does (1467). Undo renames back with a fresh `planRename(id, oldTitle)`. Note that a rename keeps the old title as an alias, so undoing leaves the new title as an alias unless the undo also removes it (`planAliasRemoval`); state the chosen behaviour in the change.
- Optional variant for Dave: keep the dialog only when inbound links would change (`plan.linkCount > 0`).

### WP2.4 Note 7: make Collections (Databases) discoverable

- `src/app/collections.js:77–81`: always render the sidebar section; when empty, show the heading and a **+ New collection** button.
- **+ New collection**: call `createCollection(db, { title: 'Untitled collection', schema: [] })` (`src/utils/collections.js:475`), then `createView` (543) with `{ title: 'All rows', type: 'table' }` (as `starterViews` does, 560), then `openCollections(id)`. Only the Notion import creates collections today (`notion-import.js:363`).
- Empty state `src/components/collection-view.js:371`: add **+ New collection** beside the import hint.
- Slash menu: add `{ key: 'database', group: 'insert', label: 'Database', hint: 'New collection' }` (and match `collection` in `#slashItems`, 1549) to `SLASH_ITEMS` (`block-editor.js:34`). `#chooseMenu` must handle an action item rather than a block type; strip the `/token`, restore the block, and call a new `BlockEditor` option callback (for example `onCreateCollection`) wired in `editor.js` to a lazy `import('../app/collections.js')`.
- App menu: add a **Collections** item in the Views group (`index.html:76–84`), wired in `main.js` `#wireChrome` to the lazy module.
- Palette: optional **New collection** command in `palette-commands.js` beside 176–189.
- Label "Databases": wording choice for Dave; routes can match both words without renaming the feature.

### WP2 verification

- `test/features.html`: click an image with the mouse, then press Backspace, `mod+C`, `mod+X` through real keyboard focus (`page.keyboard` in Playwright is better than dispatched events).
- New `test/e2e/editor-feedback.spec.mjs`: image click + Backspace deletes; image click + copy puts Markdown on the clipboard (Chromium clipboard permission); banner drop/paste sets an image banner; title change with the setting off saves without the dialog and shows Undo; Settings persists `confirmTitleRename` across reload; empty vault shows the Collections sidebar section and **+ New collection** creates and opens a collection; `/database` creates one.
- Unit: `normalizeSettings` keeps/defaults `confirmTitleRename`; `settings-record` accepts a boolean.
- `test/e2e/banner.spec.mjs` must still pass.

## WP3 — Right-click context menu

- One `contextmenu` listener per surface, all checking `e.shiftKey`: when Shift is held, return without `preventDefault()` so the browser menu opens. Also open on the keyboard Menu key and `Shift+F10`.
- Menu primitive: follow `#openBlockActions` (`block-editor.js:1743–1796`) — a `role="menu"` element on `document.body`, `moveMenuFocus`, outside `pointerdown` close, Escape returns focus to the target. Position at `e.clientX/e.clientY`, clamped to the viewport. Prefer a small shared helper so block, banner and sidebar menus share one implementation; load it lazily if the budget requires.
- Targets and items:

| Target | Items | Backed by |
| --- | --- | --- |
| Text block (`.blk[contenteditable="true"]`) | Cut, Copy, Paste, formatting (Bold, Italic, Strikethrough, Code, Link), block actions | Native clipboard for text; WP1.2 formatting helper; `#runBlockAction` |
| Block selection (`selectedIds`) | Copy, Cut, Delete, Duplicate, Turn into | `#copySelected`, `#deleteSelected`, WP1.2 duplicate |
| Image / divider / date (`selectedId`) | Copy, Cut, Delete; image: Replace (file picker) | WP2.1; `#deleteBlock`; `#pickAndInsertImage` (1871) |
| Any block | Copy block link | `block-editor-phase5.js:36–48` logic (`assignBlockId`) |
| Banner (`.editor__banner`) | Change, Paste image, Reposition (image banners), Remove; with no banner: Add banner, Paste image | `banner.js` controls (120–132), `banner-picker.js`, WP2.2 |
| Sidebar note (`.note-item`) | Open, New sub-note, Pin/Unpin, Move to Trash | `note-list.js` callbacks, `main.js:428,447,1456`. **Rename** from the sidebar has no direct action today (rename goes through the title field and Link tools); **Duplicate note** does not exist. Add them only as separate work, or leave them out. |

- Paste from a menu cannot read the clipboard without permission in every browser; use `navigator.clipboard.readText()` / `read()` and fall back to a notice telling the user to press `⌘V`, as the existing "clipboard denial provides a visible manual-paste fallback" smoke expects (`test/e2e/support/smokes.mjs:1272`).
- Editable inputs (title, search, dialogs) keep the browser menu.
- Verification: new `test/e2e/context-menu.spec.mjs` — right-click each target shows the menu and runs an item; Shift+right-click does not open it; Escape closes and restores focus; Menu key opens it; axe scan (`npm run test:a11y`) passes.

## WP4 — Multi-column blocks & cross-block editing

### WP4.1 Columns (note 4)

Constraints from the code:

- The block model is flat (`blocks.js:5–8`); schema v7 reserves `parent` for Phase 4 and reads nesting from `indent`.
- Raw HTML blocks are byte-preserved (`docs/spec/nfm.md` §11, §17), and `parseRecord` stores original bytes in `raw` when needed (`note-record.js:181`).
- DOMPurify forbids `style` attributes (`markdown.js:114`), so column widths must use classes, not inline styles.

Proposed storage, to be decided: a container written as raw HTML that older NoteForge versions already keep verbatim, for example

```html
<div class="nf-columns">
<div class="nf-column">

Left **column**

</div>
<div class="nf-column">

Right column

</div>
</div>
```

- Parser: recognise the container like the `<details>` branch (`blocks.js:170–190`), tracking depth and skipping fences, and store it as one block whose `text` is the exact source. Inner Markdown is parsed with `parse()` for rendering and editing.
- Alternative: `::: columns` fenced-div syntax (Pandoc-style), which is shorter but is plain paragraph text in other Markdown tools.
- Editor: render columns side by side; each column hosts its own rows. The current editor binds events on one host and indexes blocks in one flat array (`#indexOf`, 808), so child blocks need either nested `BlockEditor` instances per column or a parent/child index. Drag between columns extends `#onDrop` (2030).
- Narrow panes and phones: stack columns vertically.
- Slash item `/columns` (2 columns by default), 2–3 columns.
- Round trip: add generated corpus cases (`test/fixtures/nfm/build-corpus.mjs`) and keep the §17 invariants and byte-identical projection.
- Export: HTML export uses sanitized `renderMarkdown` (`src/utils/export.js:3`); `<div>` is allowed by DOMPurify by default, and export CSS needs column rules.

### WP4.2 Cross-block text selection and editing (note 6 Phase B)

- Phase A (WP1.2) gives block-level selection and actions within the current per-block `contenteditable` design.
- True character-level selection across blocks needs one editing surface or a custom selection layer over many `contenteditable`s. The Phase 4 spike recommends keeping the current block editor (TipTap is a no-go under current budgets: 166.6 KiB gzip added against the precache headroom).
- Recommendation: build Phase A first; design Phase B on the Phase 2 record model with block IDs, after the precache budget decision. A custom cross-block selection (mapping DOM ranges to block offsets, drawing highlights, applying typing/Backspace/paste across the range) is possible without TipTap but is the largest item in this spec.

### WP4 verification

- Unit: round-trip tests for columns (`test/roundtrip.test.mjs`, `test/nfm-conformance.test.mjs`), record projection (`test/record-vault.test.mjs`).
- Playwright: create columns from `/columns`, type in each column, drag a block across columns, reload and compare Markdown; narrow viewport stacks columns.

## Budget impact

Measured on `main` at `6be24be` with `npm run build && node test/bundle-budget.mjs --json`:

| Route | Gzip bytes | Budget | Headroom |
| --- | --- | --- | --- |
| `shell` | 76,629 B | 100,352 B | 23,723 B |
| `precache` | 295,911 B | 296,960 B | **1,049 B** |

The roadmap note recorded `shell` 75,037 B and `precache` 296,839 B (121 B headroom) before release 1.5.0; the numbers above are current.

The service worker precaches the shell and every built asset (`public/sw.js` `CORE` includes all of `assets/`), so lazy chunks also count toward `precache`. The block editor is part of the startup shell (`src/app/main.js:8` imports `Editor` from `src/components/editor.js`, which imports `block-editor.js`), so WP1 and most of WP2 add shell bytes too; shell headroom is large, precache headroom is not.

`ROADMAP.md` records the precache budget decision as open ("Dave decides whether to raise the 290 KiB cap"), and `QUEUE.md` holds Q-008 to Q-011 on it (claimed by `claude:cloud` at `6be24be`). WP1–WP4 are blocked on the same decision unless precache is raised or trimmed, or each WP is measured and shown to fit. Lazy-loading menus (WP3) only helps if the chunk is excluded from precache, which changes offline behaviour.

Raising a budget needs an edit to `test/bundle-budgets.json` and a row in the budget log in `docs/implementation/performance_budgets.md`.

## Decisions needed

1. Precache budget: raise, trim, or keep (blocks WP1–WP4 unless they fit in 1,049 B).
2. Windows/Linux `Alt+←/→`: leave as browser Back/Forward, or keep note Back/Forward outside editable fields.
3. `⇧⌘K`: insert a Markdown link or a wikilink.
4. Title confirm off: always apply directly, or still ask when inbound links would change.
5. Collections label: keep "Collections" or show "Databases".
6. Columns syntax: raw HTML container or `:::` fenced container.
7. Phase B cross-block editing: custom selection layer on the current editor, after Phase A.
