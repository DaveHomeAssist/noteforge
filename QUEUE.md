# NoteForge Queue — Ground Lift lane (`DaveHomeAssist/noteforge`)

> **One task list:** `DB | Agent Work Queue` in Dave's Notion is the task list for every agent, and its page holds the full rules. This file is this repo's claim lock and working copy of those rows. Claim here first by push, then set the matching row (Queue Key `noteforge/Q-001`) to agree. Every new task gets a row too. Close both in the same session, with the date, the result and a commit or PR link. If the two disagree, check git and the PR, then correct both. If you cannot write to Notion, update this file and say so in your report.

> **How to Claim (Cross-Agent Protocol — Grok Bot, Codex, Claude):**
> Canonical protocol: `/home/box/Dave/queues/CLAIM-PROTOCOL.md`.
> 1. Sync first: `git fetch origin && git pull --rebase origin main`.
> 2. Pick the highest-priority `open` task whose dependencies are `done` (or reclaim a `claimed` task whose `lease_until` is expired by >15m with no branch/PR commits in 30m).
> 3. Set `status: claimed`, `claimed_by: <agent>:<host-or-bot>`, `claimed_at`, `lease_until` (+2h). Commit `queue: claim Q-XXX (<agent>)` and push to `main`. On conflict, rebase and pick another `open` task — never force-push or overwrite an active claim.
> 4. Work on a feature branch, verify, land on `main` when green (direct fast-forward; no new PRs), then mark `[x]` / `status: done` (or `status: blocked` with exact blocker) and push `queue: complete Q-XXX (<agent>)`.
> 5. **Never run autonomously:** spending, destructive deletions, external sends. Notion writes are allowed.

- **Window:** Mon Dec 21, 2026 – Mon Jan 4, 2027 (2-week scope is an estimate; no capacity or ownership figure recorded)
- **Baseline:** `main` at `da95829` (Release 1.4.0: Collections Sprint 1, Dec 20). Shell budget 98.0 KiB gzip (100,352 B); precache budget 290.0 KiB gzip (296,960 B, approved Dec 20). Since Release 1.6.0 (`b387f3a`, Dec 23) the precache budget is 312.0 KiB gzip (319,488 B, approved Dec 23).
- **Box mirror:** `/home/box/Dave/queues/ground-lift.md` mirrors this file for box-level readers; claims are made in this repo file, not in the mirror.
- **fmp-house-video:** no roadmap, backlog, queue, open items or Dependabot alerts (last change Sep 25, 2026); no sourced work for this window.

---

## Phase A — Dependency and shell headroom (first; blocks the held bumps)

- [x] **Q-001** — Shrink startup shell with lazy-chunk refactor for DOMPurify 3.5.1+ and marked 18.4.2 headroom
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-21T23:48:33-05:00`
  - `lease_until:` `2026-12-22T01:48:33-05:00`
  - `branch_or_pr:` `main` at `178b279`
  - `done_when:` Startup `shell` stays under 98.0 KiB gzip with `dompurify` 3.5.1+ and `marked` 18.4.2 applied (target ≥3 KiB headroom), `precache` ≤ 290.0 KiB gzip, all route budgets pass, `npm run check`, typecheck, unit and Playwright suites pass with no UX change, and the change is on `main` with Deploy NoteForge green.
  - `notes:` Source: PRJ | NoteForge "Next Action"; CHANGELOG 1.4.0 (DOMPurify 3.5.1 measured 98.5 KiB; marked 18.4.2 with Vite 8.4.4 measured 102.1 KiB). Blocks Q-003. Done: `178b279` on `main`; startup `shell` 97.5 -> 73.3 KiB gzip (24.7 KiB headroom), `precache` 280.6/290.0 KiB gzip; Deploy NoteForge green incl. deploy: https://github.com/DaveHomeAssist/noteforge/actions/runs/50983052821

- [x] **Q-002** — Regenerate `public/icons.svg` for lucide-static 1.94 and refresh screenshot baselines
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T01:05:26-05:00`
  - `lease_until:` `2026-12-22T03:05:26-05:00`
  - `branch_or_pr:` `main` at `4298bda`
  - `done_when:` `npm run check` passes with lucide-static 1.94 and the visual job matches the regenerated baselines.
  - `notes:` Source: PRJ | NoteForge "Next Action"; CHANGELOG 1.4.0 (Lucide 1.94 needs a regenerated sprite and new baselines). Baseline regeneration uses the `visual-baselines` workflow (hosted runner); run it once, no re-runs. Done: `26200ab` (lucide-static 1.94.0 sprite) + `4298bda` (58 container visual baselines) on `main`; Deploy NoteForge green incl. visual, verify node 22/24, and deploy: https://github.com/DaveHomeAssist/noteforge/actions/runs/50990809779

- [x] **Q-003** — Land the held Dependabot #63 updates (DOMPurify 3.5.1, marked 18.4.2, lucide-static 1.94, TypeScript 7.1.2)
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T01:54:22-05:00`
  - `lease_until:` `2026-12-22T03:54:22-05:00`
  - `branch_or_pr:` `main` at `ff033c5`
  - `done_when:` `main` carries the four updates with shell, precache, unit, browser and visual gates green, and Deploy NoteForge is green.
  - `notes:` Depends on Q-001 and Q-002. #57 was closed by Dependabot on Dec 20, 1:32 PM ET as superseded; #61 (closed) was replaced by #63. Update Dec 22 1:32 AM ET: Dependabot closed #63 as superseded and opened #64 (`dependabot/npm_and_yarn/minor-and-patch-9a782f14fa`) with the same remaining 3 updates (dompurify ^3.5.1, marked ^18.4.2, typescript ^7.1.2). Done: `ff033c5` on `main`: dompurify 3.5.0 -> 3.5.1, marked 18.1.0 -> 18.4.2, typescript 7.0.2 -> 7.1.2 (lucide-static 1.94.0 landed in Q-002). Local: check, typecheck (46 errors before and after; exit 0), 587/587 unit, features 34/34, budgets pass. Startup `shell` 73.3 KiB gzip (75,031 B / 100,352 B), `precache` 285.4 KiB gzip (292,294 B / 296,960 B), all routes within budget. Deploy NoteForge green incl. visual, verify node 22/24, and deploy: https://github.com/DaveHomeAssist/noteforge/actions/runs/50997284983 . #63 was closed by Dependabot Dec 22 1:32 AM ET (superseded by #64); Dependabot closed #64 Dec 22 2:11 AM ET as no longer needed.

- [x] **Q-004** — Re-check open rows of DB | NoteForge | Issue Backlog against current `main` (proposed)
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T02:35:14-05:00`
  - `lease_until:` `2026-12-22T04:35:14-05:00`
  - `branch_or_pr:` `none (read-only audit)`
  - `done_when:` Each of the 6 open backlog rows has dated local evidence of fixed or still reproducible, written into this queue's notes.
  - `notes:` Read-only on Notion (zero Notion writes). Checked Dec 22, 2026 ~2:45 AM ET against `main` `90f45ab` (same code as `63b288e`); 6 open rows. (1) Failed-import lockout / callback-after-destroy: fixed on main, `src/components/banner.js` clears `pickerLoad` on failure and guards destroyed controls; `test/e2e/banner.spec.mjs` 6/6 pass. (2) Six-hour soak: still-open, qualification only; no uninterrupted six-hour evidence in repo. (3) Stale second window (High): fixed on main by 1.3.0 `9899d85`; `test/e2e/durability.spec.mjs:40` passes (Chromium locally; Chromium/Firefox/WebKit in CI 50997284983). (4) Rename safety capture (High): fixed on main by `9899d85`; `test/e2e/durability.spec.mjs:62` passes on all three engines in CI 50997284983. (5) #48: fixed on main, merged Dec 15 as `f3dd9f0` with its e2e `test/e2e/feature-recovery.spec.mjs:85`, which passes. (6) #52: obsolete, closed by Dependabot Nov 30; `npm run check` reports icons.svg current (Lucide 1.94.0). Full evidence: local note /workspace/gl8-queue-1221/q004-backlog-audit.md. The Notion rows can be updated now.

## Phase B — Collections Sprint 2 (roadmap Phase 3 "Collections and views"; continues Sprint 1 shipped in 1.4.0)

- [x] **Q-005** — Table view depth: resizable and reorderable columns, inline cell editing, virtualized past 200 rows
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T02:45:36-05:00`
  - `lease_until:` `2026-12-22T04:45:36-05:00`
  - `branch_or_pr:` `main at 78411cf`
  - `done_when:` Editing a cell changes the row's NFM frontmatter, column resize/reorder persist in the saved view, a 500-row collection stays responsive, and all gates pass with shell < 98.0 KiB.
  - `notes:` Source: NOTEFORGE_2_ROADMAP.md Phase 3 `Views`. Done: `d5075f8` (feature) + `78411cf` (test width assertion) on `main`. Table headers get a pointer-drag resize handle (also Left/Right arrow keys on the focused handle); widths save per view in `view_column_widths` frontmatter. Columns reorder by drag-and-drop or Alt+Left/Alt+Right on the header button, saved in `view_columns` (Title stays first). Inline cell editing (Sprint 1) writes the row frontmatter through the normal save path. Tables over 200 rows render only the visible window with spacer rows. Tests: 6 new unit tests in `test/collections.test.mjs` (widths, reorder, inline edit, 500-row window math) and headless Chromium smoke `test/e2e/collections-table.spec.mjs` (resize, keyboard + drag reorder, save, reload, inline edit, 500-row virtual scroll). Local: check, typecheck (46 errors, baseline 47), 593/593 unit, features 35/35, durability-chromium 237/237, budgets pass. Startup `shell` 73.3 KiB gzip (75,043 B / 100,352 B), `precache` 287.3 KiB gzip (294,211 B / 296,960 B), all routes within budget. First CI run 51006878192 on `d5075f8` failed only on the new smoke test: it compared the saved width with the rendered header width, which differs by 3.48 px on CI; fixed in `78411cf`. Deploy NoteForge green incl. visual, verify node 22/24, deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51011447259

- [x] **Q-006** — Board view: drag cards between groups by select or status
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T04:03:05-05:00`
  - `lease_until:` `2026-12-22T06:03:05-05:00`
  - `branch_or_pr:` `main` at `feb6c54` + `95578df`
  - `done_when:` Dropping a card in another group writes the new select/status value to that row's frontmatter, with a keyboard alternative, and tests cover it.
  - `notes:` Source: Phase 3 "Views". Done: `feb6c54` + `95578df` on `main`; `shell` 73.3 / 98.0 KiB gzip, `precache` 287.7 / 290.0 KiB gzip; Deploy NoteForge green incl. deploy & release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51022081897

- [x] **Q-007** — Add List, Gallery, Calendar and Timeline views (six views total)
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T09:56:15Z`
  - `lease_until:` `2026-12-22T11:56:15Z`
  - `branch_or_pr:` `main` at `3adc829`
  - `done_when:` List, Gallery (cover and properties), Calendar (any date property) and Timeline (date range) can be saved as views, and switching between the six views takes under 100 ms on 500 pages.
  - `notes:` Source: Phase 3 "Views" and exit criteria. Done: `3adc829` on `main`; `shell` 73.3 / 98.0 KiB gzip (75,037 / 100,352 B), `precache` 289.9 / 290.0 KiB gzip (296,839 / 296,960 B, 121 B headroom); 596 unit tests + 38 Playwright feature E2E tests green (500-row view switching 30–89 ms across all 6 views); Deploy NoteForge green incl. deploy & release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51030146013

- [x] **Q-008** — Groups, hidden properties and per-view templates; views remain NFM notes
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T10:24:22Z`
  - `lease_until:` `2026-12-25T12:00:00Z`
  - `branch_or_pr:` `main` at `b387f3a`
  - `done_when:` Grouping, hidden properties and per-view templates work in every view type, and saved views survive backup, export and reload.
  - `notes:` Source: Phase 3. Depends on Q-007. Done: Every view type groups, hides properties and starts new notes from a template; saved views survive backup, export and reload with zero loss. Dave, 2026-12-23: "Finish Collections" and, for the offline limit, "Raise it to 312". Released as 1.6.0 and live on both sites. Format and rules: `docs/spec/collections.md`. Shell 77.0 of 98 KiB, precache 308.7 of 312 KiB. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 .

- [x] **Q-009** — Relations and rollups across collections; formulas in a sandboxed expression language
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T10:24:22Z`
  - `lease_until:` `2026-12-25T12:00:00Z`
  - `branch_or_pr:` `main` at `b387f3a`
  - `done_when:` Relation, rollup and formula columns compute live values (no `eval`), and relations and rollups update incrementally when a linked row changes.
  - `notes:` Source: Phase 3. Sprint 1 stores these column types but shows imported rollup/formula values read-only. Done: Relations, 22 kinds of rollup and formulas are worked out when shown and never stored, so nothing needs a manual refresh; the formula language has its own parser and evaluator, no `eval`. An equipment record round trip keeps every ID, relation and unknown value. Dave, 2026-12-23: "Finish Collections" and, for the offline limit, "Raise it to 312". Released as 1.6.0 and live on both sites. Format and rules: `docs/spec/collections.md`. Shell 77.0 of 98 KiB, precache 308.7 of 312 KiB. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 .

- [x] **Q-010** — Structure Health panel
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T10:24:22Z`
  - `lease_until:` `2026-12-25T12:00:00Z`
  - `branch_or_pr:` `main` at `b387f3a`
  - `done_when:` Panel lists untyped notes, type mismatches, dangling links, duplicate IDs and orphaned children, each with a one-click fix that is undoable/revision-protected, with tests.
  - `notes:` Source: Phase 3. Done: The panel lists rows without properties, values that do not fit, links to missing notes, repeated IDs and notes without a parent; each has a one-press fix with Undo. Dave, 2026-12-23: "Finish Collections" and, for the offline limit, "Raise it to 312". Released as 1.6.0 and live on both sites. Format and rules: `docs/spec/collections.md`. Shell 77.0 of 98 KiB, precache 308.7 of 312 KiB. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 .

- [x] **Q-011** — Chart block bound to a view; manual sibling order in the tree
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T10:24:22Z`
  - `lease_until:` `2026-12-25T12:00:00Z`
  - `branch_or_pr:` `main` at `b387f3a`
  - `done_when:` A chart block renders count/sum/group-by from a view as inline SVG, and tree siblings can be reordered with an insert-between drop line; both round-trip through NFM.
  - `notes:` Source: Phase 3. Done: The chart block draws bars or a line from a view as inline SVG; siblings move by drag with a drop line or by Alt+Shift+Up and Down; both are kept in the note text. Dave, 2026-12-23: "Finish Collections" and, for the offline limit, "Raise it to 312". Released as 1.6.0 and live on both sites. Format and rules: `docs/spec/collections.md`. Shell 77.0 of 98 KiB, precache 308.7 of 312 KiB. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 .

- [x] **Q-016** — Visible way into Collections, richer filters, Obsidian Bases adapter
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T10:24:22Z`
  - `lease_until:` `2026-12-25T12:00:00Z`
  - `branch_or_pr:` `main` at `b387f3a`
  - `done_when:` A New collection button, menu entry and slash command exist; filters support any-of groups, comparisons and relative dates; table views import from and export to `.base` files; tests cover each.
  - `notes:` Source: ROADMAP.md Release 2.3 "Not yet queued" and EDITOR_FEEDBACK_AND_SHORTCUTS.md item 7. Dave, 2026-12-23 5:19 AM ET: "Finish Collections". Done: Sidebar section, menu entry and slash command; any-of and all-of filter groups, comparisons and relative dates; `.base` import and export. Medians for switching six views on 500 pages were 13 to 51 ms. Dave, 2026-12-23: "Finish Collections" and, for the offline limit, "Raise it to 312". Released as 1.6.0 and live on both sites. Format and rules: `docs/spec/collections.md`. Shell 77.0 of 98 KiB, precache 308.7 of 312 KiB. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51470586068 .

- [x] **Q-012** — Notion-workflow parity checklist for Phase 2/3
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T10:38:33Z`
  - `lease_until:` `2026-12-22T12:38:33Z`
  - `branch_or_pr:` `main` at `9f6cacd`
  - `done_when:` A checked-in checklist maps Dave's Notion database workflows to Phase 2/3 requirements with pass/fail per workflow, using the equipment/component manifest as a candidate collection and preserving IDs, relations, sources and export/restore.
  - `notes:` Source: PRJ | NoteForge "Next Step". Local files exported from Notion only; no live Notion calls or writes. Done: `9f6cacd` on `main` adds `docs/roadmap/NOTION_WORKFLOW_PARITY_CHECKLIST.md` (docs only). Scorecard of 32 workflows against `3adc829`: 14 Pass, 13 Partial, 5 Fail. Equipment/component candidate: 16 local NNC catalogs (16 models, 149 components, 61 sources) imported as three Notion-style CSVs; 612/612 relation wikilinks resolve; re-import keeps extra properties and note ids; portable backup restore 232/232 notes identical. Gaps: rollups, formulas, groups, Structure Health, chart (Q-008 to Q-011); typed properties, date ranges, ID-preserving folder export (Q-014). `npm run check` and 596/596 unit tests pass; shell and precache unchanged (docs only). Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51037001020 . Zero Notion calls or writes.

- [x] **Q-013** — Two-week TipTap/NFM round-trip spike to decide Phase 4 editor core
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-22T11:12:57Z`
  - `lease_until:` `2026-12-22T13:12:57Z`
  - `branch_or_pr:` `main` at `bc8d0be`
  - `done_when:` Spike report states whether the TipTap NFM round trip is byte-identical over the golden corpus, with bundle impact, and records the editor recommendation.
  - `notes:` Source: NOTEFORGE_2_ROADMAP.md Phase 4 decision ("two-week spike at the start of Phase 3"). Competes with Q-005–Q-011 for the same window; keep it lazy and within budgets. Done: `bc8d0be` on `main` adds `docs/roadmap/TIPTAP_NFM_SPIKE_REPORT.md` (docs only; no dependency, src or dist change). Byte-identical round trips over 53 docs (42 NFM corpus + 11 golden): NoteForge today 24/53, stock TipTap 7/53, custom NFM nodes 13/53, hybrid source-preserving blocks 53/53. Bundle: custom TipTap build 166,572 B gzip (162.7 KiB) vs current block editor 15,023 B (14.7 KiB); precached it would put precache 166,451 B over budget (121 B headroom now), and TipTap alone exceeds the 120 KB editor-route target. Recommendation: no-go for TipTap as the Phase 4 editor core under current budgets; keep and evolve the current block editor, revisit only if Dave's precache budget decision leaves room for about 150–167 KiB gzip. Deploy NoteForge green incl. visual, verify node 22/24, deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51043063024 . Zero Notion calls or writes.

## Phase C — Phase 2 record model (schema v7), done

- [x] **Q-014** — Phase 2 record model, schema v7 (per-note keys, block IDs, typed properties, edge index, NFM projection, v6→v7 migration)
  - `status:` `done`
  - `claimed_by:` `claude:cloud`
  - `claimed_at:` `2026-12-23T08:28:36Z`
  - `lease_until:` `2026-12-23T10:28:36Z`
  - `branch_or_pr:` `main` at `0453b13`
  - `done_when:` Golden corpus byte-identical, single-note save in a 5,000-note vault < 20 ms, backup and export round-trip.
  - `notes:` Decision (Dave, 2026-12-23 3:26 AM ET, "Phase 2 next"), then "Complete the phase thoroughly through deployment" (3:34 AM ET). Done: `e761bcf` on `main`, released as 1.5.0; `0453b13` restored a share image that the systembydave.com sync requires. Notes can be stored as blocks with permanent IDs and typed properties; Markdown projects back byte for byte. An existing vault converts only when its owner accepts, after a verified backup downloads; new vaults start on schema v7. Contract, failure cases and rollback rule: `docs/architecture/record_model_v7.md`. Evidence: the median save took 0.8 ms in Chromium, 1 ms in Firefox and 2 ms in WebKit, and the slowest took 6 ms for one save in 5,000 notes; backups restore with zero differences for v6 and v7 in every pairing; interruption, second window, legacy save and conflict review pass in Chromium, Firefox and WebKit. Precache stays under 290 KiB with about 1.0 KiB left, so Q-008 to Q-011 stay held. Rollback rule: any build put live must keep the schema v7 reader. Deploy NoteForge green incl. deploy and release: https://github.com/DaveHomeAssist/noteforge/actions/runs/51303414263 . Zero Notion calls or writes.

## Phase D — Editor core (Release 2.4)

- [x] **Q-017** — Inline formatting in place, format keys and toolbar
  - `status:` `done`
  - `claimed_by:` `grokbot:ground-lift`
  - `claimed_at:` `2026-12-28T00:10:46-05:00`
  - `lease_until:` `2026-12-28T02:10:46-05:00`
  - `branch_or_pr:` `main` at `8ecc531`, deployed at `bc7050c`
  - `done_when:` Bold, italic, underline, strikethrough, code, highlight and links show in the block being edited, by key and by toolbar; the corpus and golden notes stay byte-identical after load, save and reload; an edit changes only its own block.
  - `notes:` Source: ROADMAP.md Release 2.4. Dave, 2026-12-24: "Keep mine" (NoteForge's own editor, no outside editor components). Design: `docs/architecture/editor_core.md`. Reclaimed by grokbot:ground-lift Dec 28, 2026 12:10 AM ET: the claude:cloud lease expired Dec 25, 7:00 AM ET, and `ci/check` has had no commits since Dec 24, 4:52 AM ET. The work is built on `ci/check` (tip `04d643d`, CI 51559648160 green). Done 2026-12-28: Landed Dec 28, 2026 from `ci/check` (tip `04d643d`, rebased onto `main` as `3fbebd7`..`42758b5`) plus `8ecc531` (format-key tests for Ctrl and ⌘). The block being edited shows bold, italic, underline, strikethrough, code, highlight and links; Ctrl/⌘+B, I, U, E, Shift+S, Shift+H and Shift+K and the selection toolbar apply them. Local: check, typecheck (46, baseline 46), 813/813 unit, Playwright 733 passed in Chromium and Firefox (one unrelated record-vault timeout passed on rerun, 25/25); new `test/e2e/editor-format-keys.spec.mjs` 7/7 in Chromium and Firefox. Shell 100,040 / 100,352 B gzip, precache 306,338 / 319,488 B gzip; budgets unchanged. CI 52234042784 on `8ecc531` failed only on the pre-existing Firefox flake `conflict-recovery.spec.mjs:269` (same test timed out once on `main` at `eeec5c0`, Dec 24); fixed in `bc7050c`. CI 52240261698 on `bc7050c` green, including deploy and release v1.8.0: https://github.com/DaveHomeAssist/noteforge/actions/runs/52240261698 .

- [x] **Q-018** — Select, type and format over several blocks
  - `status:` `done`
  - `claimed_by:` `none`
  - `claimed_at:` `none`
  - `lease_until:` `none`
  - `branch_or_pr:` `main` at `8ecc531`, deployed at `bc7050c`
  - `done_when:` Drag, Shift+arrow and Select All cover several blocks; typing, Backspace, Enter, paste, copy, cut and formatting act on the whole selection as one undo step, in Chromium, Firefox and WebKit.
  - `notes:` Source: ROADMAP.md Release 2.4 and EDITOR_FEEDBACK_AND_SHORTCUTS.md item 6. Claim released 2026-12-28: it expired 2026-12-25 12:00 UTC. Unmerged work is on [`ci/check`](https://github.com/DaveHomeAssist/noteforge/tree/ci/check) at `04d643d`; start from it. Done 2026-12-28 by grokbot:ground-lift while landing Q-017: Selection over several blocks (drag, Shift+arrow, Ctrl/⌘+A twice, Ctrl/⌘+click) with typing, Enter, delete, paste, copy, cut and formatting on the whole selection shipped in 1.7.0; `test/e2e/editor-core.spec.mjs` covers it in Chromium, Firefox and WebKit. Landed Dec 28, 2026 from `ci/check` (tip `04d643d`, rebased onto `main` as `3fbebd7`..`42758b5`) plus `8ecc531` (format-key tests for Ctrl and ⌘). Shell 100,040 / 100,352 B gzip, precache 306,338 / 319,488 B gzip; budgets unchanged. CI 52234042784 on `8ecc531` failed only on the pre-existing Firefox flake `conflict-recovery.spec.mjs:269` (same test timed out once on `main` at `eeec5c0`, Dec 24); fixed in `bc7050c`. CI 52240261698 on `bc7050c` green, including deploy and release v1.8.0: https://github.com/DaveHomeAssist/noteforge/actions/runs/52240261698 .

- [x] **Q-019** — Nested blocks and new blocks
  - `status:` `done`
  - `claimed_by:` `none`
  - `claimed_at:` `none`
  - `lease_until:` `none`
  - `branch_or_pr:` `main` at `8ecc531`, deployed at `bc7050c`
  - `done_when:` Lists, quotes, callouts and toggles hold children; columns, math, bookmark cards and synced blocks can be added and edited; all of it is Markdown an older build keeps byte for byte.
  - `notes:` Source: ROADMAP.md Release 2.4 and EDITOR_FEEDBACK_AND_SHORTCUTS.md item 4. Depends on Q-017. Claim released 2026-12-28: it expired 2026-12-25 12:00 UTC. Unmerged work is on [`ci/check`](https://github.com/DaveHomeAssist/noteforge/tree/ci/check) at `04d643d`; start from it. Done 2026-12-28 by grokbot:ground-lift while landing Q-017: Nested blocks (lists, quotes, callouts, toggles, columns) and math, bookmarks and synced blocks shipped in 1.8.0; `test/e2e/editor-nest.spec.mjs` and `test/block-extras.test.mjs` cover them. Landed Dec 28, 2026 from `ci/check` (tip `04d643d`, rebased onto `main` as `3fbebd7`..`42758b5`) plus `8ecc531` (format-key tests for Ctrl and ⌘). Shell 100,040 / 100,352 B gzip, precache 306,338 / 319,488 B gzip; budgets unchanged. CI 52234042784 on `8ecc531` failed only on the pre-existing Firefox flake `conflict-recovery.spec.mjs:269` (same test timed out once on `main` at `eeec5c0`, Dec 24); fixed in `bc7050c`. CI 52240261698 on `bc7050c` green, including deploy and release v1.8.0: https://github.com/DaveHomeAssist/noteforge/actions/runs/52240261698 .

- [x] **Q-020** — Multi-block drag, move to page, copy link and block comments
  - `status:` `done`
  - `claimed_by:` `none`
  - `claimed_at:` `none`
  - `lease_until:` `none`
  - `branch_or_pr:` `main` at `8ecc531`, deployed at `bc7050c`
  - `done_when:` Selected blocks move together by drag, can move to another note, and can carry a note to self.
  - `notes:` Source: ROADMAP.md Release 2.4. Depends on Q-018. Claim released 2026-12-28: it expired 2026-12-25 12:00 UTC. Unmerged work is on [`ci/check`](https://github.com/DaveHomeAssist/noteforge/tree/ci/check) at `04d643d`; start from it. Done 2026-12-28 by grokbot:ground-lift while landing Q-017: Multi-block drag, move to another note, copy link for several blocks and block comments shipped in 1.8.0; `test/e2e/editor-blocks.spec.mjs` covers them. Landed Dec 28, 2026 from `ci/check` (tip `04d643d`, rebased onto `main` as `3fbebd7`..`42758b5`) plus `8ecc531` (format-key tests for Ctrl and ⌘). Shell 100,040 / 100,352 B gzip, precache 306,338 / 319,488 B gzip; budgets unchanged. CI 52234042784 on `8ecc531` failed only on the pre-existing Firefox flake `conflict-recovery.spec.mjs:269` (same test timed out once on `main` at `eeec5c0`, Dec 24); fixed in `bc7050c`. CI 52240261698 on `bc7050c` green, including deploy and release v1.8.0: https://github.com/DaveHomeAssist/noteforge/actions/runs/52240261698 .

## Held

- [ ] **Q-015** — Delete leftover merged branches in noteforge
  - `status:` `blocked`
  - `claimed_by:` `none`
  - `claimed_at:` `none`
  - `lease_until:` `none`
  - `branch_or_pr:` `none`
  - `done_when:` Only `main` and branches with open work remain, after confirming each deleted branch's work is on `main`.
  - `notes:` Destructive deletion; parked. Current remote branches besides `main`: chore/session-naming-format and claude/audit-findings-1206 (fully merged); claude/deps-1220 (#62), claude/reconcile-1220 (#59), dependabot/github_actions/actions-321546ba53 (#56), fix/webkit-focus-flake-current-main (#48) (PRs merged, branches carry extra commits); claude/webkit-focus-flake (#47 closed); dependabot/npm_and_yarn/minor-and-patch-c7ab37c450 (#63 open, keep).
