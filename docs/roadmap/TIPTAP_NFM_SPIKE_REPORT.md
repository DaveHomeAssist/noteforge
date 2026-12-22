# TipTap / NFM round-trip spike (Phase 4 editor core decision)

Queue task: **Q-013**. Run against `main` at `09975ad` (feature code identical to `3adc829`; later commits only touch `QUEUE.md` and add the Q-012 docs).
Date: 2026-12-22, about 6:15 AM ET. Author: grokbot:ground-lift.

Roadmap context (`docs/roadmap/NOTEFORGE_2_ROADMAP.md`, Phase 4): replace the hand-rolled raw/rendered block canvas with **TipTap (ProseMirror)** and a custom NFM schema, parser and serializer, "after a two-week spike proves the NFM round trip". Phase 4 exit criterion: **golden corpus byte-identical**; editor route ≤ 120 KB gzip.

This spike adds no dependency to NoteForge. Everything ran in `/tmp/tiptap-nfm-spike`; `package.json`, `package-lock.json`, `src/` and `dist/` are unchanged.

## 1. Setup

```sh
mkdir -p /tmp/tiptap-nfm-spike && cd /tmp/tiptap-nfm-spike && npm init -y
npm install @tiptap/core @tiptap/starter-kit @tiptap/pm @tiptap/markdown \
  @tiptap/extension-table @tiptap/extension-list @tiptap/extension-image esbuild linkedom
node spike.mjs            # round trips -> results.json
```

Versions: TipTap 3.35.3 (`core`, `starter-kit`, `pm`, `markdown`, `extension-table`, `extension-list`, `extension-image`), marked 17.0.6 (pulled in by `@tiptap/markdown`; NoteForge ships marked 18.4.2), esbuild 0.28.2, Node 24.

**Corpus (53 documents):**
- the 42 block cases of the NFM conformance corpus `test/fixtures/nfm/corpus.json` (every case with a `blocks` check);
- the 11 golden notes from `test/golden/sources.mjs` (4 seed notes + 7 schema-v3 fixture notes).

Each document is parsed by TipTap's Markdown parser, loaded into a ProseMirror document built from the TipTap schema (`nodeFromJSON` + `check()`), and serialized back with TipTap's Markdown serializer. "Byte-identical" means the output string equals the input string exactly.

Three TipTap strategies, plus NoteForge's current serializer as the baseline:

| Strategy | What it is |
|---|---|
| **NoteForge today** | `serialize(parse(source))` from `src/utils/blocks.js` |
| **Stock TipTap** | `@tiptap/markdown` + StarterKit + TableKit + TaskList/TaskItem + Image |
| **Custom NFM nodes** | Stock plus three custom nodes with TipTap Markdown tokenizers: a frontmatter atom that keeps the raw YAML block, a raw `<details>` toggle atom, and an inline wikilink/embed atom that keeps its raw `[[...]]` text |
| **Hybrid (source-preserving blocks)** | The document is split into top-level chunks (frontmatter, then blank-line separated blocks, keeping fences and `<details>` whole). Each chunk is parsed into TipTap; each chunk keeps its original source slice. An unchanged chunk is written back verbatim; only an edited chunk is written by the custom TipTap serializer. A chunk TipTap cannot load into its schema is kept as an opaque raw chunk |

## 2. Round-trip results

| Strategy | NFM corpus (42) | Golden notes (11) | All (53) | Rate |
|---|---|---|---|---|
| NoteForge today | 14 | 10 | **24** | 45% |
| Stock TipTap | 6 | 1 | **7** | 13% |
| Custom NFM nodes | 8 | 5 | **13** | 25% |
| Hybrid (source-preserving blocks) | 42 | 11 | **53** | 100% |

Stock TipTap failures: 39 content differs, 2 trailing newline / CRLF only, 5 rejected by the schema (empty document ×2, empty blockquote, nested task list, inline image inside a paragraph).
Custom NFM nodes failures: 33 content differs, 2 trailing newline / CRLF only, the same 5 schema rejections.

Hybrid: 8 of 140 chunks could not be loaded into the TipTap schema and were kept opaque (a mixed task-list chunk, a bare `>` quote line, an inline image in a paragraph, blank chunks and the two empty documents). They still round-trip because their original bytes are kept.

Edit check on the hybrid: input `# Title\n\nPara one with [[Link]].\n\n\n- a\n- b\n\n> [!note] Keep\n> me\n`. Editing the paragraph text to "Para one edited " gave `# Title\n\nPara one edited [[Link]].\n\n\n- a\n- b\n\n> [!note] Keep\n> me\n`: the edited block kept its wikilink, and the triple blank line and callout in untouched blocks stayed byte-identical.

### By construct

Counts are byte-identical documents per feature.

| Construct | Cases | NoteForge today | Stock TipTap | Custom NFM nodes | Hybrid |
|---|---|---|---|---|---|
| Wikilinks | 3 | 1 | 0 | 0 | 3 |
| Embeds `![[...]]` | 1 | 1 | 0 | 1 | 1 |
| Block IDs `^id` | 4 | 2 | 2 | 2 | 4 |
| Date tokens `@date()` | 2 | 1 | 2 | 2 | 2 |
| Due tokens `@due()` | 1 | 1 | 0 | 0 | 1 |
| Task lists | 3 | 0 | 0 | 0 | 3 |
| Callouts `> [!note]` | 2 | 2 | 0 | 0 | 2 |
| Quotes | 1 | 0 | 0 | 0 | 1 |
| Toggles `<details>` | 4 | 2 | 0 | 1 | 4 |
| Frontmatter | 2 | 0 | 0 | 0 | 2 |
| Headings | 3 | 0 | 0 | 0 | 3 |
| Tables | 4 | 1 | 0 | 0 | 4 |
| Code fences | 3 | 1 | 1 | 1 | 3 |
| Lists | 4 | 0 | 0 | 0 | 4 |
| Paragraph soft breaks | 1 | 0 | 1 | 1 | 1 |
| Images | 1 | 1 | 0 | 0 | 1 |
| CRLF / empty / mixed | 3 | 1 | 0 | 0 | 3 |
| Golden notes | 11 | 10 | 1 | 5 | 11 |

### Where TipTap changes bytes (stock and custom NFM nodes)

- **Wikilinks:** `[[Wiki]]` is escaped to `\[\[Wiki\]\]`; `\[[Escaped]]` becomes `\[\[Escaped\]\]`. The custom wikilink node fixes real links and embeds, but escaped forms still change.
- **Callouts:** `> [!note] Title` becomes `> \[!note\] Title`.
- **Frontmatter:** the closing `---` is read as a divider or setext underline; `---\ntitle: x\n---\nBody` gains a blank line. The custom frontmatter node keeps the YAML bytes but the blank line after it is still inserted.
- **Toggles:** stock escapes `<details>` to `&lt;details&gt;`. The raw toggle node keeps simple toggles, but nested toggles containing a fence get blank lines and a stray closer, and attribute/case variants stay escaped.
- **Tables:** cells are padded to column width, `:--` becomes `:---`, a leading newline is added, borderless tables are rewritten.
- **Lists:** `*` and `+` become `-`; `3. 7.` renumbered; loose lists get blank lines or indentation changed; tab indents become spaces.
- **Headings:** adjacent headings get blank lines between them; `_it_` becomes `*it*`; `&` becomes `&amp;` in heading text.
- **Fences:** `~~~` becomes ` ``` `; unclosed fences gain a closer; ```` fences and indented fences are rewritten.
- **Dividers:** `***`, `___`, `- - -` all become `---`.
- **Block IDs:** `- item ^b_2` becomes `- item ^b\_2`.
- **Escapes:** `\@due(...)` loses its backslash.
- **Line endings:** CRLF becomes LF; trailing newline handling differs.
- **Schema rejections:** an empty document, a bare `>` quote line, a nested task list under a task item, and an inline image inside a paragraph produce ProseMirror documents the schema refuses.

These are the same kinds of normalization the NFM spec lists for NoteForge's own serializer (`docs/spec/nfm.md` section 17), but TipTap adds more of them, especially escaping, table padding, and blank lines between blocks.

## 3. Bundle impact

Minified ESM builds with esbuild, gzip level 9 (same as `test/bundle-budget.mjs`).

| Build | Raw bytes | Gzip bytes | Gzip KiB |
|---|---|---|---|
| TipTap core + StarterKit (editor only, no Markdown) | 398,487 | 127,507 | 124.5 |
| + `@tiptap/markdown` | 449,225 | 143,582 | 140.2 |
| + Markdown + tables + task lists + image (stock spike) | 524,544 | 166,421 | 162.5 |
| + custom wikilink node (custom spike) | 524,942 | **166,572** | **162.7** |
| NoteForge current block editor, bundled alone (`block-editor.js` + `blocks.js` + small helpers) | 48,544 | 15,023 | 14.7 |

Largest parts of the custom TipTap build (bytes in output, raw): `@tiptap` 202,643; `prosemirror-view` 100,443; `prosemirror-model` 45,230; `marked` 41,715; `prosemirror-tables` 34,606; `prosemirror-transform` 33,783; `linkifyjs` 20,419.

Current budgets on `main`:

| Route | Now | Budget | Headroom |
|---|---|---|---|
| `shell` | 75,037 B (73.3 KiB) | 100,352 B (98.0 KiB) | 25,315 B |
| `precache` | 296,839 B (289.9 KiB) | 296,960 B (290.0 KiB) | **121 B** |

Impact of adding the custom TipTap build (166,572 B gzip):

- **Precached (today's service worker precaches every file in `dist/assets`):** `precache` becomes 463,411 B, which is **166,451 B over** the 296,960 B budget. Even dropping `marked` (18,427 B gzip), which Phase 4 plans to do, leaves it about 148,024 B over.
- **Startup shell:** the current editor is imported by `src/app/main.js`, so swapping it in place would also push `shell` over its budget. TipTap would have to be a dynamic `import()`.
- **Network-lazy:** first paint (`shell`) is unchanged, but the first note open downloads 166,572 B more. Offline use still needs the chunk, and because `public/sw.js` precaches all of `dist/assets`, a lazy chunk still counts toward `precache` unless the service worker gains an explicit exclusion list. Excluding it would make offline editing depend on a runtime cache.
- **Phase 4 editor route budget (≤ 120 KB gzip):** TipTap alone is 162.7 KiB gzip, over that limit before any NoteForge editor code or NFM serializer is added.

## 4. Recommendation

**No-go for TipTap as the Phase 4 editor core under the current budgets and the byte-identical NFM requirement.** Keep the current block editor and evolve it on the Phase 2 record model.

Reasons:
1. **Round trip:** neither stock TipTap (7/53) nor TipTap with custom NFM nodes (13/53) is byte-identical, and both are worse than NoteForge's current serializer (24/53). Reaching 53/53 needs the hybrid design, where unchanged blocks are written back from their original source. That design works, but it means NoteForge still owns NFM serialization per block, so TipTap does not replace the NFM layer; it sits on top of it.
2. **Size:** 166.6 KiB gzip added, against 121 B of precache headroom and a 120 KB editor-route target. The current block editor bundles to about 15 KiB gzip.
3. **Cost:** custom nodes are still needed for wikilinks, embeds, callouts, toggles, frontmatter, block IDs, `@date()` and `@due()`, which is most of the NFM surface.

What TipTap would still buy: inline marks, nested nodes, history, and collaboration bindings later (Phase 8). If those become necessary, the hybrid source-preserving design is the only measured path to byte-identical output.

**Go criteria to revisit TipTap** (all required):
- A precache budget decision from Dave that leaves room for about 150–167 KiB gzip, or an agreed service-worker exclusion for the editor chunk with offline behaviour accepted.
- The hybrid design proven on edited blocks: every edit to one block rewrites only that block, and the golden corpus stays byte-identical after load, save and reload.
- The five schema rejections handled (empty document, bare `>`, nested task items, inline images) without opaque fallbacks for ordinary notes.
- Editor route ≤ 120 KB gzip, or that target changed deliberately.

**Middle path worth testing later:** keep NoteForge's block model and serializer, and use TipTap/ProseMirror only inside the block being edited for inline marks. That keeps NFM bytes under NoteForge's control, but it still carries most of the TipTap size, so it faces the same budget gate.

## 5. Limits of this spike

- The custom nodes cover frontmatter, toggles and wikilinks/embeds only. A full custom NFM serializer (callouts, tables, lists, block IDs, escapes) could close more gaps, but it would be a large project and would still carry the TipTap size.
- The hybrid splitter is a spike-grade line splitter, not a production parser.
- Sizes are standalone esbuild bundles. Inside NoteForge's Vite build, shared chunks would change the exact numbers, but not the order of magnitude.
- No typing-latency or editing-behaviour measurements were made; this spike covers round trip and size only.
