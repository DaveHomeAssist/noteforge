# Collections: stored format and behavior

Status: v1, 2026-12-23. Describes what the code does today. Tests that hold it:
`test/collections.test.mjs`, `test/collection-engine.test.mjs`, `test/formula.test.mjs`,
`test/structure-health.test.mjs`, `test/bases.test.mjs`, `test/note-order.test.mjs`,
`test/equipment-roundtrip.test.mjs` and `test/e2e/collections-*.spec.mjs`.

## 1. Where everything lives

Everything a collection needs is in the Markdown of ordinary notes. There is no
second store, no index file and no setting to lose.

| Thing | Stored as |
| --- | --- |
| Collection | a note with `noteforge_collection: true` and a `collection_schema` list |
| Row | a child note; each property is a frontmatter key, the note's title is the Title column |
| Saved view | a child note with `noteforge_view: <type>` |
| Template | a child note with `noteforge_template: true` |
| Chart | a fenced `nf-chart` block in any note |
| Manual page order | `noteforge_order: <number>` on the note |

**Both vault formats.** All of this is note text above the vault gateway, so a vault
still on schema v6 and one on schema v7 store the same bytes and behave the same.
Updating a vault neither adds nor drops anything here, and a backup or JSON export of
one restores into the other. A folder export writes the note text but not which note is
a child of which, so it carries values and views but not membership.

**Unknown keys are kept.** A key, filter or column setting this version does not know is
written back unchanged when the note is edited.

## 2. Columns: `collection_schema`

```yaml
collection_schema:
  - name: Status
    type: status
    options: [Ready, In use, Repair]
  - name: Rack
    type: relation
    target: "[[Racks]]"
  - name: Value
    type: formula
    formula: prop("Unit price") * Quantity
```

Types: `text`, `number`, `select`, `status`, `multi-select`, `date`, `date-range`,
`boolean`, `url`, `email`, `phone`, `person`, `files`, `relation`, `rollup`, `formula`,
`created-time`, `edited-time`. An unknown type reads as `text`.

`collection_defaults` is a map of values a new row starts with.

### Computed columns

Relations that point back, rollups, formulas, `created-time` and `edited-time` are
worked out when shown and **never stored**. `src/core/collection-engine.js` remembers
which notes each value was read from and forgets it when one of those notes changes, so
nothing needs a refresh and an edit never recalculates a whole collection. A value that
an import wrote into a computed column is left in the note and shown only while the
column has no definition of its own.

- **Relation** — a list of quoted wikilinks. `target` is the collection the picker offers.
  Renaming a note rewrites the relations that name it.
- **Relation back** — a relation with `inverse: <property>` lists the rows of `target`
  whose `<property>` links here. It is read only: one side stores the link.
- **Rollup** — `rollup: { relation, property, aggregation }`. Aggregations:
  `show_original`, `show_unique`, `count`, `count_values`, `unique`, `empty`, `not_empty`,
  `percent_empty`, `percent_not_empty`, `checked`, `unchecked`, `percent_checked`,
  `percent_unchecked`, `sum`, `average`, `median`, `min`, `max`, `range`,
  `earliest_date`, `latest_date`, `date_range`.
- **Loops** — a formula or rollup that leads back to itself shows an error in the cell.

A blank stays blank. A sum over no numbers is blank, not zero.

## 3. Formula language

`src/utils/formula.js` parses and walks an expression itself. It uses no `eval` and no
`Function`, reaches no object or prototype, and has no assignment or loop. Source is
limited to 4,000 characters, nesting to 60 levels and a text result to 20,000 characters.

- Values: numbers, text in single or double quotes, `true`, `false`, lists in `[ ]`.
- A property: `prop("Unit price")`, or its name alone when it is one word.
- Operators: `+ - * / % ^`, `== != < <= > >=`, `and or not` (also `&& || !`), `a ? b : c`.
- A call can be written `lower(Name)` or `Name.lower()`.

| Group | Functions |
| --- | --- |
| Logic | `if`, `empty`, `isEmpty`, `isTruthy` |
| Text | `length`, `contains`, `startsWith`, `endsWith`, `lower`, `upper`, `trim`, `replace`, `split`, `slice`, `concat`, `join`, `text`, `toString` |
| Numbers | `number`, `toNumber`, `round`, `toFixed`, `floor`, `ceil`, `abs`, `sqrt`, `min`, `max`, `sum`, `average`, `median` |
| Lists | `first`, `last`, `at`, `unique`, `sort`, `reverse`, `list` |
| Dates | `date`, `dateAdd`, `dateSubtract`, `dateBetween`, `year`, `month`, `day`, `today`, `now` |

Dates are calendar days, not times, so `now()` is today. Renaming a property rewrites the
formulas, filters, rollups and views that name it.

## 4. Views

`noteforge_view` is `table`, `board`, `list`, `gallery`, `calendar` or `timeline`.

| Key | Meaning |
| --- | --- |
| `view_filters` | list of filters; a row must pass all of them |
| `view_sorts` | list of `{ property, direction }` |
| `view_group` | property that groups the rows, in every view type |
| `view_collapsed` | groups that are folded |
| `view_columns` | property order; without `view_hidden` it is also exactly what shows |
| `view_hidden` | properties not shown; with it, a new property appears by itself |
| `view_column_widths` | map of pixel widths |
| `view_date`, `view_date_end` | dates for calendar and timeline |
| `view_template` | `[[Template]]` that new rows in this view start from |

A filter is one of:

```yaml
view_filters:
  - { property: Status, op: equals, values: [Ready, Repair] }
  - any:
      - { property: Unit price, op: gt, values: ["10000"] }
      - { property: Due, op: within, values: [next 7 days] }
  - formula: Quantity * 2 > 10
```

`op` is `equals`, `not_equals`, `contains`, `not_contains`, `gt`, `gte`, `lt`, `lte`,
`within`, `empty` or `not_empty`. `any` and `all` hold filters and can nest. A date value
is a date, `today`, `yesterday`, `tomorrow` or a shift such as `today+7` or `today-2w`
(`d`, `w`, `m`, `y`). A period for `within` is a date, `this|last|next week|month|year`,
`past N days` or `next N days` (also weeks, months, years). Weeks start on Sunday.
Relative dates are worked out when the view is drawn. An unfinished filter is ignored.

## 5. Templates

A template is a child note, not a row. A new row copies its frontmatter, without
`noteforge_template`, and its body. The template named by the view is used by the New row
button; any other can be picked from the menu beside it.

## 6. Structure Health

Finds rows without any of the collection's properties, values that do not fit their
property, links to notes that do not exist, repeated IDs (properties named ID or ending
in ID, plus `notion_id` and `noteforge_id`), notes whose parent is gone, and frontmatter
that cannot be read.

Every fix, one or all, is a single transaction that first saves a revision of each note
it changes. The notice afterwards offers Undo, and History keeps the revisions. No fix
drops a value: one that cannot be converted without loss makes its property a text
property, and one missing from a property's options is added to them.

## 7. Chart block

````
```nf-chart
view: [[Equipment]]
type: bar
group: Status
measure: sum
property: Value
```
````

`view` names a collection or a saved view and brings its filters and grouping. `type` is
`bar` (default) or `line`. `measure` is `count` (default), `sum` or `average`, the last
two of `property`. Only settings are stored; the picture is drawn from today's rows as
inline SVG with a text description. Unknown lines are kept. Any other Markdown app shows
the settings as a code block.

## 8. Manual page order

With the Manual sort, siblings follow `noteforge_order`, then title. Placing a note
between two others writes one number between theirs, and only when there is no room left
is the group numbered again. The first move from another sort numbers the siblings as they
stand and switches to Manual, with Undo. Reordering does not change a note's edited date
and makes no revision.

## 9. Obsidian Bases: `.base`

Export writes every saved view and formula. Import adds a file's views and formulas to a
collection, or makes a new collection from it. A `.base` file holds no rows.

- Table, list and gallery become `table`, `list` and `cards`. Bases has no board,
  calendar or timeline, so those are written as `table` and the export says so.
- What Bases cannot express is kept under a `noteforge` key, on the file for the schema
  and on each view for the rest. Coming back, a view's key is used only while the rest of
  that view still says the same, so an edit made in Obsidian wins.
- Row membership is written as `file.inFolder("<Collection>")`.
