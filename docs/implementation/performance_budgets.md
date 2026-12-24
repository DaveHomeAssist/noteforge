# Performance and storage budgets

These budgets apply to every feature phase. Measurements use Node 22 and the CI browser/machine unless a release report names an approved exception and its owner.

## Interaction budgets

| Surface | Corpus and measurement | Required result |
| --- | --- | --- |
| Search | 1,000 schema-valid notes; time from an input event to the final visible and accessible result count after any scheduled work | p95 under 150 ms over at least 20 representative queries after warm-up |
| Editor input | 500-character typing/composition scenario while autosave, a background database emit, and a note metadata update occur | No dropped/duplicated characters, no unexpected caret or selection movement, no interrupted IME composition, and p95 input-to-DOM reflection under 50 ms |
| Derived views | 1,000 notes with links, tasks, dates, and properties; open and update one note | No full-vault synchronous rebuild on an ordinary keystroke; p95 visible update under 150 ms |
| Long lists | 1,000 results, revisions, tasks, or reconciliation rows | Windowed/virtualized rendering or equivalent bounded DOM; keyboard focus and announcements must remain correct across windows |
| Workspace restore | Maximum supported persisted tabs with a two-pane layout | First usable note appears without waiting for non-active panes; invalid/deleted IDs are discarded without a blocking error |

Search baseline on 2026-08-19: pure `rankNotes()` over 1,000 notes measured 0.098 ms median and 0.179 ms p95 on Node `v22.22.1`. This diagnostic leaves nearly all of the 150 ms interaction budget available for event handling, rendering, and accessibility state updates.

## Build budget (policy v2, from 2026-09-27)

Every route has a gzip budget in `test/bundle-budgets.json`. `npm run test:budget`
(`test/bundle-budget.mjs`) measures a finished `dist/` with Vite's build manifest
(moved to `build-meta/manifest.json`, never deployed) and fails when any route is
over. CI runs it after every build on Node 22 and 24.

- **What a route counts.** `shell` is `index.html` plus every CSS and JavaScript
  file the entry loads before the app is usable. Every other route counts only
  what it adds on top of the shell: its lazy chunks, their static imports, and
  their stylesheets. `precache` is every file the service worker stores for
  offline use. Each file is gzipped at level 9 and the sizes are summed.
- **Why gzip.** Users download compressed bytes; raw bytes over-penalize
  repetitive code and under-penalize dense code. Raw sizes are still printed.
- **Initial budgets.** Measured gzip plus 10%, rounded up to the next KiB, on
  2026-09-27 at `main` plus the Playwright suite (Node 22.22.1, Vite 6.4.3).
  `collections` joins the table when Phase 3 builds it.
- **Adding a lazy feature.** Add its entry modules to an existing route or a new
  one in the same PR. A route entry the build does not contain fails the gate
  (exit 2), so a renamed module cannot silently drop out of a budget.

| Route | Loads | Measured gzip | Budget |
| --- | --- | ---: | ---: |
| shell | first paint | 75,571 B | 100,352 B (98 KiB, raised 2026-12-06) |
| editor | outline, backlink index, navigation | 5,389 B | 6,144 B |
| graph | graph view | 3,092 B | 4,096 B |
| recovery | history, backup center, recovery, backup core | 26,160 B | 29,696 B |
| retrieval | palette and its command list, find/replace, saved views, archive, bulk actions, link tools | 24,139 B | 29,696 B (raised 2026-10-01) |
| daily | daily notes, capture, tasks, calendar | 19,629 B | 22,528 B |
| properties | properties view, YAML parser | 43,344 B | 48,128 B |
| workspace | tabs and panes, clipper, folder reconciliation | 24,665 B | 27,648 B |
| settings | settings, Trash | 4,193 B | 5,120 B |
| dialogs | in-app confirm dialog and toasts, on first use | 3,001 B | 4,096 B |
| banner | note banner picker, gradient presets, Reposition (added 2026-10-01) | 2,181 B | 3,072 B |
| conflicts | comparison, draft recovery and resolution (Phase 1 repair) | 6,252 B | 7,168 B |
| storageRecovery | read-only recovery reader before activation | 2,183 B | 3,072 B |
| vaultRefresh | clean-window reconciliation and resume watcher | 2,254 B | 3,072 B |
| records | record codec and the format update offer (added 2026-12-23) | 4,977 B | 6,144 B |
| collections | live engine, every view, Structure Health, charts, .base files (added 2026-12-23) | 52,475 B | 58,368 B |
| precache | everything offline | 220,873 B | 319,488 B (312 KiB, raised 2026-12-23) |

### Measurements

| Date | Change | shell | daily | properties | precache |
| --- | --- | ---: | ---: | ---: | ---: |
| 2026-09-27 | Budgets set (Vite 6.4.3, marked 15) | 75,571 B | 19,629 B | 43,344 B | 220,873 B |
| 2026-09-27 | marked 18, Vite 8 (Rolldown groups for the runtime and YAML) | 74.1 KiB | 18.5 KiB | 41.1 KiB | 210.9 KiB |
| 2026-10-01 | Before Tier 1 split (`db9971f`) | 82,352 B | 19,631 B | 42,177 B | 230,324 B |
| 2026-10-01 | Tier 1 split: banner picker and palette command list leave the shell | 80,242 B | 19.2 KiB | 41.2 KiB | 232,013 B |
| 2026-10-03 | Conflict recovery checkpoint, not releasable | 84,022 B (54 B over) | 19,633 B | 42,246 B | 243,817 B (105 B over) |
| 2026-10-03 | Window refresh checkpoint, not releasable | 84,735 B (767 B over) | 19.2 KiB | 41.3 KiB | 245,709 B (1,997 B over) |
| 2026-10-03 | Separate per-window session state, not releasable | 85,269 B (1,301 B over) | 19,653 B | 42,259 B | 246,229 B (2,517 B over) |
| 2026-10-04 | Atomic identity checkpoint, not releasable | 87,494 B (3,526 B over) | 20,288 B | 43,253 B | 253,172 B (9,460 B over) |
| 2026-10-04 | Final Phase 1 candidate f64812d with option C; limits rebaselined to the approved caps | 92,770 B | 20.3 KiB | 42.2 KiB | 258,731 B |
| 2026-10-18 | Feature recovery: essential CSS and invocation boundary in shell; feature JS and History presentation stay lazy; caps unchanged | 98,873 B | 19,974 B | 42,222 B | 262,719 B |
| 2026-12-23 | Before the record model (`dfc5e91`) | 73.3 KiB | 19.0 KiB | 41.0 KiB | 296,839 B |
| 2026-12-23 | Record model (schema v7), build target es2022, shared chunks grouped; caps unchanged. The SVG share image stays in `public/` because the systembydave.com sync requires it (392 B) | 74.7 KiB | 18.4 KiB | 37.3 KiB | 295,911 B |
| 2026-12-23 | Collections complete (1.6.0): dialogs and startup services grouped by route, which saves about 11 KiB | 77.0 KiB | 15.7 KiB | 37.3 KiB | 316,135 B |
| 2026-12-24 | Editor core, first part (1.7.0): formatting in place, toolbar, selection over blocks. NoteForge's own renderer replaces `marked`; caps unchanged | 90.6 KiB | 15.7 KiB | 37.3 KiB | 305.3 KiB |
| 2026-12-24 | Editor core, second part (1.8.0): nested blocks, columns, math, bookmarks, synced blocks, comments. NoteForge's own property reader replaces `yaml`; the format commands leave the shell and are counted in the properties route; caps unchanged | 97.7 KiB | 15.7 KiB | 24.6 KiB | 299.1 KiB |

The session-state change adds no dependencies and does not raise any limit.
Its build remains blocked by the existing shell/precache budgets. It separates
window navigation from the durable write queue; layout storage failure does not
become a note-save failure. Final emitted sizes must be rechecked after the
remaining Phase 1 integration and compatibility work.

The window refresh route uses the same new-route calculation. Existing shell
and precache limits remain unchanged and failing; there is no approved exception.
The following local persistence diagnostics use synthetic 1,000/5,000-note
vaults in Playwright Chromium, Firefox and WebKit on this Mac. Twenty measured
ordinary saves follow five warm-up saves. Timings span Database mutation through
the completed current-write flush; optional history is replaced by a no-op, and
these are not full editor, paint, physical-device or release performance gates.

| Engine | Notes | Save p95 | One clean refresh |
| --- | ---: | ---: | ---: |
| Chromium | 1,000 | 0.3 ms | 10.9 ms |
| Chromium | 5,000 | 0.2 ms | 47.2 ms |
| Firefox | 1,000 | 1 ms | 20 ms |
| Firefox | 5,000 | 1 ms | 84 ms |
| WebKit | 1,000 | 1 ms | 50 ms |
| WebKit | 5,000 | 1 ms | 184 ms |

Each 25-save run wrote the changed note 25 times and made 75 total IDB puts
(note, vault metadata and persistence timestamp), with no cursor scans during
those saves. The separate refresh reads the full vault and rebuilds derived
state. These measurements do not establish constant-time serialization, indexing,
refresh or user interaction. Timer resolution and host load affect short samples.
The maintained scenario is `test/e2e/vault-refresh.spec.mjs`; the reviewed run
completed all 177 durability cases with no failures.

The conflict checkpoint adds two lazy routes using the policy v2 new-route
calculation (measured gzip plus 10%, rounded up to KiB). Existing limits are
unchanged. The optional revision lease now belongs to the recovery route, which
measures 26,349 B against 29,696 B. No dependency was added. The shell remains
54 B over its existing limit; the offline cache is 105 B over. This is
a failed release gate, not an approved exception. Additional Phase 1 work must
address the actual emitted output before release; these intermediate sizes are
not promises of final headroom.

Vite 8 without the Rolldown groups put the YAML parser in the Daily route (49.0 KiB against 22 KiB); the budget gate caught it (PR #14).

### Raising a budget

A budget rises only in a pull request that edits `test/bundle-budgets.json` and
appends a row to the log below with the measured size, the cause, what was tried
first (deferring code to a lazy route, dropping a dependency), and who approved
it. Prefer moving code out of `shell`: a feature that is not needed for first
paint belongs in a lazy route, with its CSS loaded alongside it.

### Budget log

| Date | Route | Old | New | Cause | Approved |
| --- | --- | ---: | ---: | --- | --- |
| 2026-09-27 | all | raw 257,180 B shell ceiling | table above | Policy v2 replaces the raw initial-shell ceiling (roadmap Phase 0) | Dave (roadmap Phase 0, "execute the next phase", 2026-09-26) |
| 2026-09-27 | dialogs (new) | none | 4,096 B | New lazy route for src/ui/dialogs.js (Phase 1 in-app confirm and toasts); measured 3,001 B + 10% | Phase 1 go (2026-09-26) |
| 2026-10-01 | shell | 83,968 B | 83,968 B (held) | No raise. With 1,616 B of headroom left at `db9971f`, the remaining Phase 1 shell work goes behind lazy routes first: this split moves the banner picker and the palette command list out (82,352 to 80,242 B). Slash/link/block menus are the next candidate | Dave, 2026-10-01 (approved holding the shell and splitting first) |
| 2026-10-01 | retrieval | 26,624 B | 29,696 B | The palette command list (`src/app/palette-commands.js`, about 1.6 KB gzip) now loads with the palette instead of the shell; measured 26,849 B + 10% | Dave, 2026-10-01 (same approval) |
| 2026-10-01 | banner (new) | none | 3,072 B | New lazy route for `src/components/banner-picker.js` and its CSS; measured 2,181 B + 10% | Dave, 2026-10-01 (same approval) |
| 2026-10-04 | shell | 83,968 B | 99,328 B | Phase 1 durable writes: atomic conditional storage, exact per-note save state, startup validation and basic recovery, automatic activation from both legacy backends, versioned schema migration and legacy-save capture must be available before editable startup. Final candidate (f64812d) measures 92,770 B; measured + 10% gives 100 KiB, so Dave's 97 KiB cap applies (7.1% headroom). Tried first: the 2026-10-01 split (banner picker and palette command list moved out), and keeping conflict review, archive export, refresh, recovery and other optional features in lazy routes; capture runs at every startup, so moving it to a lazy chunk would not reduce what first use downloads | Dave, 2026-10-04 (NF-DUR-BUDGET-01 = A) |
| 2026-10-04 | precache | 243,712 B | 281,600 B | Same Phase 1 work; lazy splitting cannot reduce the complete offline cache. Final candidate (f64812d) measures 258,731 B; measured + 10% gives 278 KiB, so Dave's 275 KiB cap applies (8.8% headroom) | Dave, 2026-10-04 (NF-DUR-BUDGET-01 = A) |
| 2026-12-06 | shell | 99,328 B | 100,352 B | Security update: DOMPurify 3.4.17 to 3.5.0 (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) adds about 0.5 KiB to the shell, and `main` had 0.1 KiB of headroom. Measured 99,758 B with the update; 98 KiB leaves 594 B. marked and Vite updates are held so this raise covers the security fix only | Dave, 2026-12-06 ("Security only, 98 KiB") |
| 2026-12-20 | precache | 281,600 B | 296,960 B | Collections Sprint 1: lazy Collections with saved Table and Board views, plus the local Notion CSV/Markdown importer. All new code is behind dynamic import(), so the shell stays at 97.6 KiB. Tried first: merging the new lazy modules and CSS into one chunk, inlining the CSS, rewriting the UI, and extra minification; the full feature still measured 286,189 B against 281,600 B. Shell unchanged at 100,352 B | Dave, 2026-12-20 (Option 2, relayed by Sgt Pepper: raise precache to 290 KiB, shell stays under 98 KiB) |
| 2026-12-23 | collections (new) | none | 58,368 B | New lazy route for Collections; measured 52,475 B + 10%, rounded up | Dave, 2026-12-23 ("Finish Collections") |
| 2026-12-23 | precache | 296,960 B | 319,488 B | Collections complete: relations, rollups, formulas, grouping, templates, Structure Health, charts, manual order and .base files (Q-008 to Q-011, Q-016). All of it is lazy, and the shell stays at 77.0 KiB. Tried first: one file per group of dialogs instead of one per dialog, which cut 320.1 KiB to 308.7 KiB. About 10 KiB of the count (share images, robots.txt, sitemap.xml) is not stored offline | Dave, 2026-12-23 ("Raise it to 312") |

## Build budget history (policy v1, raw initial-shell ceiling, until 2026-09-26)

The initial shell was the uncompressed `index.html` plus the CSS and JavaScript files it references directly. Hashes and source maps do not affect the calculation.

- Baseline: 214,316 bytes.
- Hard ceiling without an approved exception: 257,180 bytes (+20%, rounded up).
- Diagnostic per-artifact ceilings: HTML 8,500 bytes, CSS 31,493 bytes, JavaScript 217,187 bytes. The total ceiling is authoritative; a justified shift between CSS and JavaScript is allowed.
- Every phase recorded exact `wc -c` values after `npm run build` and compared the total with this baseline; from Sprint 2 until policy v2, `test/bundle-budget.mjs` computed the total from `dist/` and failed above the hard ceiling.
- A dependency addition must also record license, installed version, audit result, CSP impact, and its contribution to production output.

Phase 1 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
11,367 bytes + directly referenced CSS 31,795 bytes + directly referenced JavaScript
199,720 bytes = 242,882-byte initial shell, 14,298 bytes below the 257,180-byte
ceiling. The accessible recovery dialog/control markup puts HTML 2,867 bytes above
its diagnostic ceiling, and the responsive recovery styles put CSS 302 bytes above
its diagnostic ceiling. Direct JavaScript remains 17,467 bytes below its diagnostic
ceiling, so the authoritative combined budget remains green without an exception.
Recovery service/store/view/verifier chunks total 69,822 additional bytes;
they are initialized after `app.ready` during idle time or on first recovery use and
are build-time precached for offline first use. Full HTML/CSS/JavaScript output is
312,704 bytes. No dependency was added in this phase.

Phase 2 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
6,353 bytes + directly referenced CSS 31,477 bytes + directly referenced JavaScript
219,249 bytes = 257,079-byte initial shell, 101 bytes below the authoritative
257,180-byte ceiling. JavaScript is 2,062 bytes above its diagnostic ceiling, offset
by HTML being 2,147 bytes below its diagnostic ceiling and CSS being 16 bytes below;
the combined budget remains green without an exception. The production HTML is
minified during the build, and navigation, outline, contextual indexing, Link tools,
and recovery remain genuinely post-usable chunks. Deferred CSS/JavaScript totals
101,990 bytes and is build-time precached for offline first use; full HTML/CSS/
JavaScript output is 359,069 bytes. No dependency was added in this phase.

Phase 3 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
5,094 bytes + directly referenced CSS 31,941 bytes + directly referenced JavaScript
216,300 bytes = 253,335-byte initial shell, 3,845 bytes below the authoritative
257,180-byte ceiling. CSS is 448 bytes above its diagnostic ceiling, offset by HTML
being 3,406 bytes below its diagnostic ceiling and JavaScript being 887 bytes
below; the combined budget remains green without an exception. Archive, saved-view,
find/replace, bulk-action, graph, settings, Trash, Link tools, and recovery UI remain
post-usable chunks and are build-time precached for offline first use. Deferred CSS/
JavaScript plus the service worker total 165,998 bytes; full HTML/CSS/JavaScript
output is 419,333 bytes. No dependency was added in this phase.

Phase 4 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
5,442 bytes + directly referenced CSS 31,941 bytes + directly referenced JavaScript
219,791 bytes = 257,174-byte initial shell, 6 bytes below the authoritative
257,180-byte ceiling. JavaScript is 2,604 bytes and CSS is 448 bytes above their
diagnostic ceilings, offset by HTML being 3,058 bytes below its diagnostic ceiling;
the combined budget remains green without an exception. Daily/capture/task/calendar
orchestration, views, services, date/task parsers, and responsive styles remain
post-usable chunks and are build-time precached for offline first use. The task
dashboard renders at most 50 rows per visible group page, while pure derivation over
1,000 notes remained under 5 ms in repeated final Node 22 checks. Deferred CSS/
JavaScript plus the service worker total 211,450 bytes; full HTML/CSS/JavaScript/
service-worker output is 468,624 bytes. No dependency was added in this phase.

Phase 5 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
5,442 bytes + directly referenced CSS 25,335 bytes + directly referenced JavaScript
223,064 bytes = 253,841-byte initial shell, 3,339 bytes below the authoritative
257,180-byte ceiling. JavaScript is 5,877 bytes above its diagnostic ceiling,
offset by HTML being 3,058 bytes and CSS being 6,158 bytes below their diagnostic
ceilings; the combined budget remains green without an exception. YAML parsing,
the Phase 5 controller, Properties view, and responsive styles remain post-usable
chunks and are build-time precached for offline first use. Their deferred output is
129,122 bytes: `yaml` 104,706, controller 14,702, Properties JavaScript 6,575,
and Properties CSS 3,139. All deferred CSS/JavaScript plus the 5,040-byte service
worker total 352,784 bytes; full HTML/CSS/JavaScript/service-worker output is
606,625 bytes. The exact pinned dependency is `yaml` 2.9.0, ISC licensed with no
runtime dependencies; it is imported only by `src/utils/frontmatter.js`, adds no
CSP origin or directive, and the high-severity audit reports zero vulnerabilities.

Phase 6 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
5,592 bytes + directly referenced CSS 25,335 bytes + directly referenced JavaScript
225,969 bytes = 256,896-byte initial shell, 284 bytes below the authoritative
257,180-byte ceiling. JavaScript is 8,782 bytes above its diagnostic ceiling,
offset by HTML being 2,908 bytes and CSS being 6,158 bytes below their diagnostic
ceilings; the combined budget remains green without an exception. Workspace,
clipper, folder planning/reconciliation, and responsive styles remain post-usable
chunks and are build-time precached for offline first use. Their deferred output
is 59,159 bytes; all deferred CSS/JavaScript plus the 5,293-byte service worker
total 412,451 bytes, and full HTML/CSS/JavaScript/service-worker output is 669,347
bytes. Reconciliation renders at most 50 plan rows per accessible page. No
dependency was added in this phase, and the high-severity audit reports zero
vulnerabilities.

Phase 7 measurement on 2026-08-20 (Node 22.22.1, Vite 6.4.3): `index.html`
5,592 bytes + directly referenced CSS 25,335 bytes + directly referenced JavaScript
226,096 bytes = 257,023-byte initial shell, 157 bytes below the authoritative
257,180-byte ceiling. JavaScript is 8,909 bytes above its diagnostic ceiling,
offset by HTML being 2,908 bytes and CSS being 6,158 bytes below their diagnostic
ceilings; the combined budget remains green without an exception. The deferred
accessibility hardening stylesheet adds forced-colors, increased-contrast, and
reduced-motion rules without increasing the initial CSS. Exact-ID incremental
derived caches prevent ordinary note saves from rebuilding task, calendar, or
property indexes across the 1,000-note corpus; the final Node gate kept the
combined incremental update under 150 ms and the 20-query search p95 under 150 ms.
All deferred CSS/JavaScript plus the 5,348-byte service worker total 415,522 bytes;
full HTML/CSS/JavaScript/service-worker output is 672,545 bytes across 71 files.
No dependency was added in this phase, and the high-severity audit reports zero
vulnerabilities.

WEB-1 theme measurement on 2026-09-25 (Node 25.8.1 locally, Vite 6.4.3):
`index.html` 6,047 bytes + directly referenced CSS 24,199 bytes + directly
referenced JavaScript 226,865 bytes = 257,111-byte initial shell, 69 bytes below
the authoritative 257,180-byte ceiling. JavaScript is 9,678 bytes above its
diagnostic ceiling, offset by HTML being 2,453 bytes and CSS being 7,294 bytes
below theirs; the combined budget remains green without an exception. The shell
gained a hashed single-line pre-paint theme boot script, a mobile top-bar theme
toggle, a `color-scheme` declaration per theme root, theme.js mirror/meta sync,
and (from the canonical-sync work merged the same evening) the 12-character
`noteforge-build` stamp; the production CSP meta is now spliced in unescaped
(about 70 bytes) and six dead rules (the unused segmented control and legacy
textarea editor) left `styles.css`. No dependency was added.

## Revision and backup storage bounds

- Revision bodies and metadata snapshots are content-addressed by SHA-256. Identical content is stored once even when referenced by multiple revision records or rolling snapshots.
- Default revision retention is 50 records per note and 90 days. Both limits are configurable within documented safe ranges; pruning applies the age limit and then the count limit while retaining the newest revision.
- Unreferenced content-addressed blobs are garbage-collected after retention or note purge. Failed garbage collection may be retried but must be visible in storage health diagnostics.
- Rolling local vault snapshots retain at most 7 successful daily snapshots and 4 successful weekly snapshots. They share the content-addressed blob store with revisions.
- Before any history/snapshot write, the storage service checks available quota when supported. It pauses optional history before current-note persistence is endangered and reports the degraded state. It never deletes current notes to make room for history.
- The `localStorage` fallback does not store revision bodies or rolling vault snapshots. The UI reports history as unavailable and continues current-note persistence only.
- A downloaded JSON backup is the only device-independent portable backup in this program. Local revisions and local snapshots must never be labeled as equivalent to a downloaded backup.

## Index and cache bounds

- Backlink, unlinked-mention, task, calendar, property, and recent-note indexes are derived and rebuildable. They are excluded from authoritative JSON backups.
- Derived indexes update incrementally after a durable note save. A full rebuild is allowed at migration/startup or after detected corruption, never on each keystroke.
- Navigation history retains 100 entries per session. Session-persisted recents retain 50 unique live note IDs.
- Per-window session workspace persistence retains at most 20 open tab IDs. Mobile collapse does not duplicate pane/editor state. Neither field is a new shared-vault write.
- Transclusion renders to a maximum depth of 5 and tracks visited note/fragment references to terminate cycles.

## Gate policy

A budget breach blocks phase release unless the repository maintainer approves a written exception that includes the measured regression, user impact, mitigation, and follow-up owner. Correctness, data preservation, accessibility, and current-note durability take precedence over retaining optional history or caches.

### History preview checkpoint

The reviewed History restore change builds successfully but remains over the
existing limits: shell 85,451 / 83,968 gzip bytes (+1,483), precache 246,722 /
243,712 (+3,010). Relative to the per-window checkpoint this adds 182 shell bytes
and 493 precache bytes. Recovery is 26,717 / 29,696 bytes. No limit was raised
and no exception is claimed. This is not a release pass. The per-note save path
is unchanged; earlier synthetic persistence timings are historical measurements,
not a new full UI/history performance qualification.

### Planned mutation review checkpoint

The explicit refresh/retained-draft controls and bounded bulk review list build
successfully. Shell is 85,527 / 83,968 gzip bytes (+1,559); precache is 250,407 /
243,712 (+6,695). Relative to the History checkpoint these add 76 shell bytes and
3,685 precache bytes. Recovery is 27,069 / 29,696 bytes. Both existing failing
budgets remain release blockers; no limit or approval exception changed. The
correctness contract must survive any subsequent loading/bundle optimization.

### Editor adoption checkpoint

The source-baseline and buffered-draft adoption changes measure 85,729 / 83,968
gzip bytes for shell (+1,761) and 250,706 / 243,712 for precache (+6,994).
These add 202 shell bytes and 299 precache bytes to the planned-review checkpoint.
Recovery is 27,108 / 29,696 bytes. The existing shell/precache failures remain
release blockers; no limit was raised. These are build-size measurements, not
end-to-end editor or history latency acceptance.

2026-10-04 per-pane save-state checkpoint: shell 87,153/83,968 B and precache
252,692/243,712 B gzip fail. The visible status/retry/recovery controls add no
runtime dependency. Existing limits remain unchanged; the phase must resolve
these emitted-size failures before release. These measurements include the
preceding receipt/capture work and are not the incremental cost of this UI alone.

### Phase 1 recovery archive measurement (2026-10-04)

Basic startup recovery now belongs to the initial shell because it must remain
usable when a lazy recovery asset fails. Archive encoding/capture stays lazy and
adds about 1.8 KiB gzip, within the existing 3 KiB storageRecovery limit. No limit
was raised. Current shell is about 88.0 KiB against 82 KiB; precache is about
249.3 KiB against 238 KiB. Both remain failing release gates.

A local Rolldown module profile identifies the dominant initial JavaScript inputs:
block editor (75,922 rendered characters), application controller (64,958),
DOMPurify (61,541), marked (57,086), Database (49,384), editor wrapper (19,387) and
note list (18,091). These are module rendered-code lengths before final chunk
minification, not additive per-module gzip measurements. They locate candidates
for further analysis; they do not establish the value of a lazy boundary or
end-to-end startup improvement. Any boundary change must keep first-note behavior,
error recovery, warm offline operation and the route's actual usability contract
qualified. Full editor/history scale measurements and the budget decision remain
open; do not remove required safety code or relabel synchronous dependencies just
to make a route counter pass.

### Production editor and history qualification (2026-10-04)

`test/e2e/editor-scale.spec.mjs` runs the actual production build in Chromium,
Firefox and WebKit with 1,000 and 5,000 synthetic activated notes. Each case types
500 characters using real keyboard events in 25 batches, retains the normal
400 ms autosave debounce, discards five warm-up batches and measures twenty batches.
The real revision service and rolling snapshots remain enabled. A second case at
each size toggles another note's pin every fifth input, overlapping typing with
metadata writes and database notifications.

The test checks each batch's final exact save receipt, visible saved state,
caret/focus, all retained committed revision sources and unknown metadata, unchanged other notes, per-note
writes, portable backup integrity, reload, current sidebar ordering and bounded
rendered rows. It does not replace history callbacks with no-ops or force flushes
to bypass autosave during measurement. Setup/reload waits include optional
controllers and indexing; `initializedMs` is not a first-paint metric. Timing uses
the page's real clock. `beforeinput` to the next animation-frame callback is an
upper-bound scheduling proxy for DOM reflection, not a physical display or IME
measurement. Device/IME acceptance and backup restore remain separate gates.

The original ordinary cases passed, but overlapping metadata updates failed the
unchanged 50 ms input limit in WebKit: p95 61 ms at 1,000 notes and 122 ms at 5,000.
Reusing locale setup alone, then coalescing the main subscriber's sidebar redraw,
were insufficient. Property reconciliation still copied every note and requested
another redraw for unchanged Markdown. Two new unit regressions demonstrated
unrelated source serialization before repair. The final targeted WebKit rerun
measured 22 ms and 29 ms respectively after narrowing property refresh and sharing
the redraw boundary. Those are local targeted measurements, not CI or release
acceptance. Full-suite/exact-head evidence is recorded with the implementation
checkpoint. No interaction or bundle threshold was raised.

The edited fixture uses the canonical block-body whitespace specified in NFM §17;
untouched fixtures retain their final newline. An initial strict newline assertion
failed because the specified editor normalization drops a final newline on edit.
That retained diagnostic is not a new persistence defect, and this qualification
does not claim arbitrary whitespace survives editing. Original failed/aborted
attempts and their traces are retained alongside the final report.

A host pause during automated typing can legitimately produce an intermediate
autosave. The fixture tracks each submission and its history callback by exact
source, waits for the batch's final source, and checks all committed sources up
to the real retention limit. A deliberate pause in warmup exercises this path;
neither the save count nor history count is assumed to equal the batch count.
The first full run retained 528 passes, one intermediate-receipt assertion failure
and one Chromium launch failure before the banner test began. The launch process
exited with SIGKILL; its cause is unverified. Affected reruns are reported separately.

The corrected affected run passes all 12 scale cases and six banner cases without
retries/skips. Input p95 is 11–26 ms across engines and both sizes; background
WebKit is 24/26 ms. Each case retains 26 exact committed revisions, including the
controlled warmup pause. The original full run remains recorded as 528/530;
these affected reruns do not retroactively turn it into a clean full-suite pass.

### Reliability budget recommendation (answered A, Dave 2026-10-04)

Applied 2026-10-04 with Dave's caps; see the budget log. The recommendation is kept as written.

The measured repair emits 90,164 B shell and 255,447 B precache gzip. Recommend a
deliberate reliability rebaseline to 99,328 B (97 KiB) and 281,600 B (275 KiB),
using the original measured-size-plus-10%, whole-KiB policy. Recalculate against
the final candidate before approval. These are proposed limits, not approved
exceptions: the existing 82/238 KiB gates and the earlier held-shell decision
remain in force, and no budget configuration has changed.

Atomic writes, exact save state and basic failed-startup recovery belong to the
required editing boundary. Making them optional first-save dependencies would
weaken reliability; moving more code to lazy chunks would not reduce the complete
offline precache. Conflict review, archive encoding and other optional features
already have lazy routes. A general editor/controller rewrite would expand this
repair without a measured benefit sufficient to justify its risk. The proposed
additional download/cache allowance must be reviewed explicitly and entered in
the budget log with an approver before the limits change. Local interaction
measurements do not establish slow-network startup or physical-device performance.
