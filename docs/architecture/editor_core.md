# Editor core

Phase 4 of [NoteForge 2](../roadmap/NOTEFORGE_2_ROADMAP.md). Decision to build: Dave, 2026-12-24 ("Keep mine"): NoteForge's own block editor, with no outside editor components.

## Rules

1. **The note's text is the authority.** The editor never holds formatting that the Markdown does not say. Formatting commands edit Markdown.
2. **A block nobody changed keeps its bytes.** `openBlocks()` and `closeBlocks()` in `src/utils/block-source.js` use the record model's own reader and writer, so the editor and storage spell a block the same way.
3. **`parse()` and `serialize()` in `src/utils/blocks.js` do not change.** Stored v7 records are checked against them, and an older build that keeps the v7 reader must read what this one wrote. The editor builds richer blocks on top of what `parse()` returns.
4. **One inline tokenizer.** `src/utils/inline.js` decides what is bold, a link or code. The rendered view, the block being edited, copy, export and the format commands all read its tokens.

## The parts

| Part | Job | Code |
| --- | --- | --- |
| Inline tokens | Which bytes of a line are which mark | `src/utils/inline.js` |
| Format commands | Add, remove, split and join marks as small text edits | `src/utils/inline-format.js` |
| Renderer | Markdown to HTML; DOMPurify still sanitizes the result | `src/utils/markdown-html.js`, `src/utils/markdown.js` |
| Live text | The block being edited: formatted, with its exact source as `textContent` | `src/utils/live-text.js` |
| Block source | Open and save, byte for byte | `src/utils/block-source.js` |
| Selection over blocks | One selection across many editable elements | `src/components/block-range.js` |
| Toolbar | Formatting, link and block actions over a selection; loaded on first use | `src/components/block-toolbar.js` |
| Block editor | Rows, keys, menus, undo, drag | `src/components/block-editor.js` |

### Live text

The focused block shows `**bold**` as bold, and the `**` stays hidden until the caret touches it. The hidden markers are still in the DOM, so an offset in the element is an offset in the note. After each input the block is tokenized again; the DOM is replaced only when its shape changed, so ordinary typing, spell checking and input methods work on the browser's own text node.

### Selection over blocks

Each block is its own editable element, and a browser keeps a selection inside one of those. When a selection leaves its block, the canvas becomes one editable surface until the selection ends. The browser draws and extends the selection. Every change is stopped at `beforeinput` and applied to the blocks instead.

### Undo

One edit is one step, whichever number of blocks it touched. Undo puts the caret where the two states differ.

## Budget

The renderer replaced `marked` in the app, which pays for the rest. `marked` stays as a test-only package: `test/editor-core.test.mjs` compares the two on the corpus and on 5,000 generated notes.

## Evidence

- `test/editor-core.test.mjs`: tokens, format commands, renderer, and byte-identical open, save and edit over the corpus and golden notes.
- `test/e2e/editor-core.spec.mjs`: real keyboard, mouse and clipboard in Chromium, Firefox and WebKit.
- `test/e2e/editor-scale.spec.mjs`: typing latency in 1,000 and 5,000 notes.
