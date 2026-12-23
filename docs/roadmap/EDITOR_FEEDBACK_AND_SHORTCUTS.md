# NoteForge editor feedback and keyboard shortcut spec

> **Code-grounded implementation spec:** [docs/implementation/editor_feedback_and_shortcuts_spec.md](../implementation/editor_feedback_and_shortcuts_spec.md) maps every item below to exact `file:line` references on `main` at `6be24be` and sequences the work into WP1 (shortcuts), WP2 (notes 1, 2, 5, 7), WP3 (right-click menu) and WP4 (columns and cross-block editing).

Captured from Dave's notes on 2026-12-23. Checked against `main` at `e14ccba`.
Author: grokbot:ground-lift. This is a docs-only note; no code changed.

Status words used below:

- **Works**: the behaviour exists and is reachable.
- **Partial**: part of it exists, or it works only through a hidden route.
- **Buried**: it exists, but there is no visible way in (only the command palette, or only after something else exists).
- **Missing**: no code for it.
- **Conflict/Caveat**: a browser, OS or existing NoteForge binding gets in the way.

## Part 1: Captured feedback notes (Dec 23, 2026)

| # | Dave's note | Status on `main` | What the code does | Next step |
|---|---|---|---|---|
| 1 | `⌘X` / Cut doesn't work for images | **Missing** for a single image | An image block is `contenteditable="false"` (`NONTEXT` in `src/components/block-editor.js`). Clicking it sets `selectedId`; the keydown handler deletes a `selectedId` block only on Backspace/Delete. `⌘X`/`⌘C` are handled only while a multi-block selection (`selectedIds`) is active, and then they copy Markdown text. No `cut`/`copy` event handler exists anywhere in `src/`. | Handle `⌘C`/`⌘X` (and the `copy`/`cut` events) when one image, divider or date block is selected: put the image's Markdown (and the image itself when the clipboard allows) on the clipboard, and on cut delete the block as one undo step. Also offer Copy / Cut in the right-click menu (item 3). |
| 2 | `⌘V` / Cannot paste banner into the header | **Missing** | The banner (`src/components/banner.js`, picker in `banner-picker.js`) can only be set through **Add banner** (a random gradient) or **Change**, which opens a picker with gradients, **Upload an image…** and an image URL field. Neither the banner nor the header has a `paste` or `drop` handler. The block editor's paste handler (`#onPaste`) turns a pasted image file into an image block in the note body. | Accept a pasted image (file, or image URL text) on the banner strip and on the header area above the title, and accept a dropped image file there too. Add **Paste image** to the banner picker and to the banner's right-click menu. Reuse `fileToBannerDataURL` so pasted images are downscaled like uploads. |
| 3 | No right-click context menu | **Missing** | No `contextmenu` listener exists in `src/` or `index.html`, so right-click shows only the browser menu. Block actions (Turn into, Duplicate, Move up/down, Delete) open only from the hover drag handle or `⌘/`. | Add a NoteForge context menu: on text, Cut / Copy / Paste / Paste without formatting and inline formatting; on a block, the block actions plus Copy block link; on an image, Copy / Cut / Delete / Replace; on the banner, Change / Paste image / Reposition / Remove; on a sidebar note, Open / Rename / Pin / Duplicate / Move to Trash. Keep the browser menu on Shift+right-click. |
| 4 | No columns (multi-column layout) | **Missing** | No column or multi-column layout block exists. "Columns" in the code means table columns, Collection table columns, or **Split view** (two note panes side by side, `workspace-view.js`), which is not a layout inside one note. The slash menu has no Columns item. | Add a Columns block (2–3 columns of blocks) with a `/columns` slash item, drag blocks between columns, and Markdown storage that round-trips (for example a fenced container) so plain-Markdown export stays readable. Counts against the precache budget (see Part 3). |
| 5 | Required confirm for saving title should be able to be turned on/off | **Missing** (no setting) | Leaving the title field (`change` event in `src/components/editor.js`) calls `requestRename`, which opens the **Rename note safely** dialog in Link tools (`#showRename` in `src/app/main.js`, `showRename` in `link-tools-view.js`). The new title is saved only after **Apply rename**, even when no other note links to it. Settings (`src/ui/settings.js`) has only theme, font size, editor width, autosave delay and default template. | Add a Settings option **Ask before saving a title change** (on/off). When off, save the title directly through the same safe rename plan (keep the old title as an alias and rewrite inbound links), and show an Undo notice. Optionally keep the dialog only when inbound links would change. |
| 6 | No multi-line highlight / select / edit | **Partial** | Multi-block selection exists only by **Shift+click** on another block, then Backspace/Delete, `⌘C`, `⌘X` or Esc. There is no keyboard route: `#onArrowPrev`/`#onArrowNext` ignore Shift, so Shift+↑/↓ at a block edge moves the caret into the next block and drops the selection. Each block is its own `contenteditable`, so a mouse drag cannot select text across blocks. A multi-block selection supports copy, cut and delete only, not editing or formatting across the selection. | Let Shift+↑/↓ (and Shift+click / drag across blocks) extend a block selection; make typing, Backspace, paste and formatting act on the whole selection; support `⌘A` twice to select all blocks. A single editing surface (the Phase 4 TipTap spike, `docs/roadmap/TIPTAP_NFM_SPIKE_REPORT.md`) would give native cross-block text selection. |
| 7 | No Databases | **Buried** | Databases exist as **Collections**: Table, Board, List, Gallery, Calendar and Timeline views, inline cell edit, column resize/reorder, Board drag, and Notion CSV import. They are hard to find: the sidebar **Collections** section renders only when at least one collection exists (`renderSidebar` in `src/app/collections.js`); the empty Collections view says "Import a Notion database CSV to create one"; `createCollection()` is called only by the Notion import; the `/` slash menu has no Database/Collection item; the app menu has no Collections entry. The only always-visible routes are the command palette (`⌘P`) commands **Open collections** and **Import Notion database (CSV)**. | Always show a **Collections** sidebar section with **+ New collection** (using `createCollection()`), add **Collections** to the app menu, and add `/database` (and `/collection`) to the slash menu. Consider the label "Databases" next to "Collections" so Notion users recognise it. |

## Part 2: NoteForge Mac + cross-platform keyboard shortcut spec

`Mod` means `⌘` on Mac and `Ctrl` on Windows/Linux. Mac-only keys are written with `⌘`/`⌥`.
"Status" is what `main` at `e14ccba` does, read from the code.

### Editing

| Mac | Windows/Linux | Action | Status | Conflict / caveat and resolution |
|---|---|---|---|---|
| `⌘X` | `Ctrl+X` | Cut | **Partial** | Native in text. Works for a Shift+click multi-block selection (copies Markdown). Does nothing for one selected image, divider or date block (feedback 1). Fix as in feedback 1. |
| `⌘C` | `Ctrl+C` | Copy | **Partial** | Same as Cut: text and multi-block selections work; one selected image does not. |
| `⌘V` | `Ctrl+V` | Paste | **Partial** | Pastes text, or an image file as an image block in the body. Cannot paste into the banner/header (feedback 2). |
| `⇧⌘V` | `Ctrl+Shift+V` | Paste without formatting | **Works** | Every paste in the block editor already reads `text/plain`, so paste is always plain. Keep it that way; if rich paste is added later, make `⇧⌘V` the plain-paste key. |
| `⌘Z` | `Ctrl+Z` | Undo | **Works** | Editor undo stack. |
| `⇧⌘Z` | `Ctrl+Shift+Z` / `Ctrl+Y` | Redo | **Works** | `Ctrl+Y` also redoes. |
| `⌘A` | `Ctrl+A` | Select all | **Partial** | Native: selects the text of the current block only. Recommend a second `⌘A` selects every block in the note (pairs with feedback 6). |
| `⌘F` | `Ctrl+F` | Find and replace in the current note | **Works** | Overrides the browser's find bar on purpose. |
| `⌘S` | `Ctrl+S` | Save | **Works** | Notes autosave; `⌘S` only stops the browser's Save Page dialog. |
| `⌘P` | `Ctrl+P` | Command palette (Notion-style quick jump) | **Conflict/Caveat** | Notion uses `⌘P` to search or jump to a page; browsers use it for Print. NoteForge already binds `⌘P` to the command palette, which covers quick jump. Keep `⌘P` for the palette; put **Print / Export PDF** in the palette and app menu instead of a key. |
| `⌘D` | `Ctrl+D` | Duplicate selected block(s) | **Missing** | Duplicate exists in the block actions menu (drag handle or `⌘/`). Browsers use `⌘D` to bookmark the page. Recommend `⌘D` duplicates the current or selected block while focus is in the editor, and stops the bookmark dialog there. |
| `Enter` | `Enter` | New block / split block; edit a selected block | **Partial** | Splits and continues blocks. With a multi-block selection, any normal key clears the selection, so Enter does not start editing the selected block. Recommend Enter on a selected block puts the caret in it. |
| `⇧Enter` | `Shift+Enter` | Line break inside a block | **Works** | |
| `Tab` / `⇧Tab` | `Tab` / `Shift+Tab` | Indent / outdent list item | **Works** | Outside lists, Tab inserts two spaces. |

### Formatting

NoteForge stores formatting as Markdown in each block. There are no formatting key bindings today.

| Mac | Windows/Linux | Action | Status | Conflict / caveat and resolution |
|---|---|---|---|---|
| `⌘B` | `Ctrl+B` | Bold (`**text**`) | **Missing** | Wrap or unwrap the selection with `**`. No known browser conflict inside the page. |
| `⌘I` | `Ctrl+I` | Italic (`*text*`) | **Missing** | Wrap with `*`. |
| `⌘U` | `Ctrl+U` | Underline | **Missing** | Markdown has no underline, and `⌘U` is View Source in most browsers. Recommend skipping underline, or using `<u>text</u>` only if Dave wants it; if added, `⌘U` must stop View Source inside the editor. |
| `⇧⌘S` | `Ctrl+Shift+S` | Strikethrough (`~~text~~`) | **Missing** | Some browsers use `Ctrl+Shift+S` for Save Page As or screenshots. Bind it only while focus is in the editor and stop the browser default there. |
| `⌘E` | `Ctrl+E` | Inline code (`\`text\``) | **Missing** | `⌘E` is "Use selection for find" in Safari/Chrome on Mac. Bind only inside the editor and stop the default there. |
| `⇧⌘K` | `Ctrl+Shift+K` | Add link (Notion and many editors use `⌘K`) | **Missing** | `⌘K` is already **Focus search** in NoteForge, so keep it there. Recommend `⇧⌘K` for Add link, plus **Add link** in the right-click menu. |
| `⇧⌘M` | `Ctrl+Shift+M` | Add a comment | **Missing** | NoteForge has no comments yet. Do not bind until comments exist. Also, `Alt+Shift+M` already moves a focused tab to the other pane. |
| `@` | `@` | Mention a person or page | **Missing** | NoteForge links notes with `[[`, which opens note autocomplete. Unlinked mentions are detected for backlinks, but typing `@` does nothing. Recommend `@` opens the same note picker as `[[`, inserting a wikilink. |
| `/` | `/` | Open the block menu (`/h1`, `/todo`, …) | **Works** | Opens at the start of a block or after a space, outside code blocks. |

### Navigation and search

| Mac | Windows/Linux | Action | Status | Conflict / caveat and resolution |
|---|---|---|---|---|
| `⌥←` / `⌥→` | `Ctrl+←` / `Ctrl+→` | Move by word | **Conflict/Caveat** | The global handler in `src/app/main.js` runs note **Back / Forward** on `Alt+←`/`Alt+→` and calls `preventDefault()`, even while typing. On Mac that takes over Option+arrow word movement; on Windows `Alt+←` is also the browser's Back. Recommend: while focus is in an editable field, leave `⌥←`/`⌥→` (Mac) and `Ctrl+←`/`Ctrl+→` (Windows) to native word movement, and use `⌘[` / `⌘]` for note Back / Forward (below). Check in Safari and Chrome before shipping. |
| `⇧⌥←` / `⇧⌥→` | `Ctrl+Shift+←` / `Ctrl+Shift+→` | Select by word | **Conflict/Caveat** | The same Back / Forward handler also matches `Alt+Shift+←`/`→`, because it does not check Shift. The workspace tabs use `Alt+Shift+←`/`→` to reorder a focused tab, and that key press then bubbles to the global handler. Recommend the global handler ignore Shift and ignore editable fields. |
| `⌘←` / `⌘→` | `Home` / `End` | Beginning / end of line | **Works** | Native browser behaviour. |
| `⌘↑` / `⌘↓` | `Ctrl+Home` / `Ctrl+End` | Beginning / end of note | **Partial** | Native only inside the current block, because each block is its own `contenteditable`. Recommend handling it in the editor to jump to the first or last block. |
| `⇧` + arrow | `Shift` + arrow | Extend selection | **Partial** | Works inside one block. At a block edge, `#onArrowPrev`/`#onArrowNext` move the caret to the next block and the selection is lost (feedback 6). |
| `⇧⌘←` / `⇧⌘→` | `Shift+Home` / `Shift+End` | Select to beginning / end of line | **Works** | Native, inside one block. |
| `⌘P` | `Ctrl+P` | Search or jump to a page | **Works** | Command palette: notes, `>` commands, `#` headings. |
| `⌘K` | `Ctrl+K` | Focus sidebar search | **Works** | Existing NoteForge binding. |
| `⌘F` | `Ctrl+F` | Search within the current page | **Works** | Opens find and replace. |
| `⌘[` / `⌘]` | `Ctrl+[` / `Ctrl+]` | Go back / forward through opened notes | **Missing** (alternative exists) | Back / Forward is on `Alt+←`/`Alt+→` today. `⌘[` / `⌘]` are browser history in some browsers, but inside a web app they can be stopped safely when NoteForge has its own history. Recommend `⌘[` / `⌘]` for note Back / Forward, which frees Option+arrow for word movement. |
| `⌘L` | `Ctrl+L` | Copy the current note's link | **Conflict/Caveat** | `⌘L` focuses the browser address bar and cannot be relied on. There is also no addressable note link today (notes are not in the URL). Recommend a palette command **Copy link to note** once note links exist; no key. |
| `⇧⌘L` | `Ctrl+Shift+L` | Toggle light / dark mode | **Missing** | Theme toggle is in the command palette and Settings only. `⇧⌘L` has no common browser default; recommend it for the theme toggle. |
| `⌘N` | `Ctrl+N` | New note | **Works** | Existing. |
| `⇧⌘D` | `Ctrl+Shift+D` | Open Today's Daily note | **Works** | Existing. |
| `⇧⌘C` | `Ctrl+Shift+C` | Quick Capture | **Conflict/Caveat** | Existing binding. In Chrome/Edge on Windows and Linux, `Ctrl+Shift+C` opens Inspect Element. Keep it, and keep Quick Capture in the palette as the fallback. |
| `⌘G` | `Ctrl+G` | Toggle graph view | **Conflict/Caveat** | Existing binding. `⌘G` is Find Next in most browsers. Find and replace has its own next/previous buttons; keep `⌘G` unless Dave prefers Find Next. |
| `⌘\` | `Ctrl+\` | Collapse / expand the sidebar | **Works** | Existing; desktop only. |
| `Ctrl+Page Up` / `Ctrl+Page Down` | same | Cycle tabs in the active pane | **Works** | Existing. On Mac, `Ctrl+arrow` is Mission Control / Spaces by default, so Page keys are the safer choice. |
| `Esc` | `Esc` | Close menu, leave graph, close sidebar | **Works** | Existing. |

### Working with blocks

| Mac | Windows/Linux | Action | Status | Conflict / caveat and resolution |
|---|---|---|---|---|
| `⌘/` | `Ctrl+/` | Open actions for the current or selected block | **Works** | Turn into, Duplicate, Move up/down, Delete. |
| `⌥⇧↑` / `⌥⇧↓` | `Alt+Shift+↑` / `Alt+Shift+↓` | Move block up / down | **Works** | Existing. |
| `⇧` + click | `Shift` + click | Select a range of blocks | **Works** | Existing multi-block selection. Notion uses `⌘⇧`+click to add or remove single blocks; recommend adding `⌘`/`Ctrl`+click for that. |
| `⇧↑` / `⇧↓` | `Shift+↑` / `Shift+↓` | Extend block selection | **Missing** | Shift+arrow at a block edge moves the caret and drops the selection (feedback 6). |
| `⌘D` | `Ctrl+D` | Duplicate selected blocks | **Missing** | See Editing. |
| `Enter` | `Enter` | Edit a selected block | **Missing** | See Editing. |
| Backspace / Delete | same | Delete selected block(s) | **Works** | Deletes a selected image/divider/date or a multi-block selection. |
| `[[` | `[[` | Wikilink autocomplete | **Works** | Existing. |

### Collections / views

| Mac | Windows/Linux | Action | Status | Conflict / caveat and resolution |
|---|---|---|---|---|
| `⌥←` / `⌥→` | `Alt+←` / `Alt+→` | Move a Table column left / right (column header focused) | **Conflict/Caveat** | Collection table header uses `Alt+←`/`Alt+→` to reorder columns; the global handler also treats `Alt+←`/`Alt+→` as note Back / Forward. Moving `⌘[` / `⌘]` in for Back / Forward removes this clash. |
| `⌥←` / `⌥→` | `Alt+←` / `Alt+→` | Move a Board card to the lane on the left / right (keyboard) | **Conflict/Caveat** | Board keyboard moves use Alt+arrows, with the same global clash as above. |
| `Enter` / `Esc` | same | Save / cancel an inline cell edit | **Works** | Existing. |
| `⌘P` then "Open collections" | `Ctrl+P` | Open Collections | **Buried** | Only always-visible route (feedback 7). |

### Markdown typing shortcuts (already work)

`# ` heading, `- ` bullet, `1. ` numbered, `[] ` to-do, `> ` quote, triple backtick code, `---` divider.

## Part 3: Notes for planning

- Items 1, 2, 3, 5 and 7 are small, targeted editor or UI changes. Items 4 and 6 are larger; full cross-block text selection is tied to the Phase 4 editor decision.
- Editor and shell changes count against the precache budget. `ROADMAP.md` records that the precache budget decision is still open and 121 bytes were left, so new editor features need that decision or lazy-loaded chunks.
- Nothing here was written to Notion.
