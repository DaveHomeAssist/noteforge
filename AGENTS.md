# AGENTS.md

## Workspace contract

Read [ops-hub WORKSPACE_OPERATING_RULES.md](https://github.com/DaveHomeAssist/ops-hub/blob/main/90-governance/WORKSPACE_OPERATING_RULES.md) before project rules, including COMMS (one entry on the shared Agent Communications Page per session).

Delivery: push tested work straight to main when CI is green; leave no pull requests open.

## Equipment compatibility

For equipment records, catalog/database interchange or cross-product mappings,
read the pinned [ECP-1.0 contract](docs/EQUIPMENT_PLATFORM_CONTRACT.md) and
[NoteForge data adapter guidance](docs/EQUIPMENT_PLATFORM_ADAPTER.md).
Preserve native identities, unknowns, field ownership, portable content and
recovery. Instruction adoption does not authorize synchronization or migration.

## Session naming

Follow [Status Naming](https://github.com/DaveHomeAssist/skills/blob/master/status-naming.md), the canonical authority for the format, emoji registry, phases, time semantics and exceptions.

`emoji | Project/Category | Phase | Title | MM-DD`

Phase is Research, Design, Build, Audit or Scheduled. MM-DD is the session's creation date in America/New_York and never changes; traffic lights and "→ state" clauses never go in the title.

Preserve Dave's manual titles and protected or uncertain sessions. Status belongs in the body; status changes do not authorize renames or Notion writes. Local instructions extend this rule only through a named, purposeful exception; they do not maintain a competing format.

## Task queue

Claimable work lives in [QUEUE.md](QUEUE.md); follow its How to Claim header and `/home/box/Dave/queues/CLAIM-PROTOCOL.md`. Each task is also a row in `DB | Agent Work Queue` in Dave's Notion, the one task list for every agent: add, claim and close the row to match, with the date, the result and a commit or PR link.
