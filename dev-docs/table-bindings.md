# Table bindings and resources

Status: **implemented in November 2026** (the §7 sequence, #2794 to #2846);
this document records the design, and some names in it have since changed.
The design makes imports name their
tables, binds each resource to one table binding, and limits resource
reachability to that binding's chain. Resources use the same table templates
as queries. The proposal builds on the view object model in
[`view-tables.md`](view-tables.md), the template rules in
[`templated-queries.md`](templated-queries.md), and the resource design in
[`db-engine-resources.md`](db-engine-resources.md).

## 1. Problem

- **An import that omits `tables` takes every concrete table of the imported
  view.** 240 of the 393 pack imports omit `tables`. As a result, an importer's
  view can depend on tables the importer never names. A frame cannot show which
  tables it uses, and renaming a table in a base view can silently change its
  importers.
- **A resource reaches every view table over its physical table.** Discovery,
  compile-time lookup, rollup matching, stored-column substitution, and advice
  use the physical table name and definition keys. The frame that declares a
  resource only determines the view in which its alias resolves. As a result,
  analysis and suggestion read every workspace resources file, and each
  execution is planned against every declaration on the same physical table.
- **Resources render text where queries bind nodes.** A view table has a
  relation template with a context slot at each level. Route params, host
  frame ID, deployment name, and window bounds appear as `{name:Type}`
  placeholder nodes. A resource resolves `ParameterizedViewRelationNode.scoped` and
  substitutes route values through `inlineViewParameters` and `inlinedSQL`.
  Rollup bodies are text in syntax leaves; the code reparses rendered text at
  sites marked `TODO(parse-once)`. Rollup targets, index names, projection
  names, and filter dimensions hash rendered SQL. Stored column names already
  hash structural keys.

## 2. Terminology

| Term      | Meaning                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Binding   | One `ViewRelationNode` object: a table under one name in one frame's view. A declaration, derivation, or import. Each import entry creates a binding in the importer. |
| Chain     | A binding, its base, the base's base, up to a declaration. Unchanged from `view-tables.md`.                                                                           |
| Resource  | An entry of a `*.resources.json` file, bound to the binding its `table` or `from` alias names in the hosting frame's view.                                            |
| Reachable | A resource is reachable from a query level that reads binding U when the resource's binding is in U's chain.                                                          |
| Installed | Catalog objects and ledger records reported by discovery for a physical table. Installed state is read per physical table, as before.                                 |

## 3. Rules

**T1. An import lists its tables.** `imports[].tables` is required and accepts
either a list of names or the map `{ <name>: { from, params, disable_auto_scope } }`.
Omitting `tables` is a schema error. The compiler no longer imports every
table by default, and a map entry no longer replaces an omitted import.

**T2. A name in a view comes from one entry.** Two imports that expose the
same name, or a local entry that shadows an imported name, produce
`duplicate_table`, even when both paths reach the same declaration. Removing
the omitted import also removes R7 reconciliation by structural equality. A
frame that needs the same table from two sources imports one under a map name.

**T3. Every import entry is a binding.** `importViewTable` creates a
`ViewRelationNode` with origin `{ import: { base } }` whether or not the entry adds
predicates or scalars. The chain getters already return the base's objects
when an entry adds nothing (`where`, `scalars`, `predicate`,
`timeseries`), and the values that depend on them reuse the base's values
(`ViewRelationNode.fromTemplate` when `relation` is the base's, the
lowered measures when the scalars are the base's). A binding records the document
that authored its entry, so a binding names its frame.

**T4. A resource binds to the hosting frame's binding.** The alias of an entry
resolves in the view of the frame that holds the file, as today, and the
entry attaches to that binding, which the hosting frame authored by T3. A file
under a concrete route attaches to the pattern frame's binding with the
route's values. A resources file in a `+` layer is refused, because a layer's
view differs per host, as PR #2687 decides.

**T5. Reachability follows the chain.** A query level that reads binding U
considers the resources bound to U and to each base in U's chain, enabled or
disabled, and nothing else. A resource bound in `@opentelemetry/services` to
its import of `traces` is reachable from `services` and from every frame that
imports `traces` from `services`. It is not reachable from
`@opentelemetry/views/traces` or from another importer of that view. An
installed object that no reachable resource declares is not read, including
columns the exporter created; a pack declares such a column to make it
reachable, and an existing column for the same expression satisfies the
entry as today.

**T6. Projection items resolve along the chain.** Each `order_by` and
`columns` item is a row expression. It is valid when it is a physical column
of the source table (for a table declared by a `table` entry, the entry must
list the column), or when an enabled `column` resource with the same
definition key is bound to a binding at or above the projection's binding in
its chain. A column declared below the projection's binding does not count:
if `services` declares the stored column for `ServiceVersion`, a projection
in `views/traces` cannot store it.

**T7. Applicability is unchanged.** Reachability selects the candidates.
Whether a candidate serves a level still follows the rollup matching rules,
stored-column substitution, and where-implication for route-scoped resources
in `db-engine-resources.md` §4.4 and §4.5.

**T8. Resources read the table template.** The route predicates, host frame
id, deployment name, and window bounds are template slots of the table. The
parameterized view binds placeholders; a resource binding binds literal nodes. No
resource path renders text to substitute values or re-parses rendered text.

## 4. Model

### 4.1 Imports

`importedTables` builds one binding per listed name and per map entry. The
list form creates `createViewRelation(name, { import: { base } }, additions)`
with the import's `where` and `with` as the entry; the map form derives under
the importer's name as today. `reconcileImports` becomes a uniqueness check
over the names of every import and local entry. `ViewNode.parameterized`,
`lineage`, and `ancestors` are unchanged. The frame store's compiled-view
cache is unchanged: an importer's bindings are objects of the importer's
`ViewNode`, and the imported `ViewNode` keeps its own.

The pack rewrite takes two PRs. The first expands every omitted import to the
full list of names the compiler imports today, preserving behavior. It also
resolves names rejected by T2 by renaming or removing one path. The second
prunes each list to the names referenced by files in the frame's directory.
The scan covers `from`, `extend`, `table`, join targets, and bare `FROM` or
`JOIN` names in SQL text. A frame with a dynamic `from` value keeps its full
list and is identified in the PR for review. Pruning changes which tables
completion, the catalog, and `ancestors` expose for those frames; the PR will
list them.

A migration reports an error naming the import when a `.frame.json` omits
`tables`, following the view-parameters migration's handling of the same
case. Each migration sees one file and cannot resolve its imported view.
Expanding authored imports changes `workflowViewHash`, which changes detector
identities and resource definition keys once. This reset is accepted.

### 4.2 Resource bindings

The store resolves the entries of each resources file and gives the view of
the hosting frame the entries with the file's host route. A `ViewRelationNode`
builds one `ResourceNode` per entry that names it, containing the resolved
entry, the relation bound to the host route's values, the physical table, and
the file path. Resources reachable from U are the union of the resources of
the relations along U's chain (`reachableBindings`).
`DeclaredResource.table` retains the `<route>#<alias>` reference, and
`frameId` identifies the route containing the file.

The compile reads declared resources alongside installed resources. A view
instance joins the reachable `column` and `rollup` `ResourceNode`s of each
view table with the physical table's latest `InstalledResourcesNode`
(`StoredColumnTables`, `RollupTables`), and a prepared statement records the
discovery node it read. Stored-column candidates are reachable enabled column
bindings whose expression keys discovery reports as installed. Rollup
candidates are reachable enabled rollup bindings whose targets discovery
reports as installed. `DBResources` retains its installed-state shape. Where a
query level is known, chain lookups replace workspace-wide listings in
`disabledFor`, `analyzedDeclarations`, and `resourceDeclarations`. The
installer still groups declarations by physical table because installed
objects belong to physical tables, and one stored column serves every
declaration with the same definition key.

Validation keeps the
duplicate-expression check per physical table across files as a warning.
The Resources page, the catalog, and advice output show the binding as
`<frame>#<name>`.

### 4.3 Templates

A table's relation template gains slots for values bound by a route or
resource: one slot per compared route param, `_host_frame_id`,
`_deployment_name`, and the window bounds and interval that `TableSpecs`
builds for each placeholder suffix. `ViewScope.predicates` becomes a
template with one slot per param. The parameterized view binds value-free `param`
nodes, so the rendered SQL keeps its placeholders and each plan binds the
values. A resource binding
provides literal nodes for the route values and deployment name, with no
window. The change removes `ParameterizedViewRelationNode.scoped`, `inlineViewParameters`,
`inlinedSQL`, and `renderedSQL` in `rollup_shape.ts`.

Rollup planning reads nodes throughout. `DefinitionKeys.expand` already works
on nodes; `rollup_measure_plan.ts` builds its inserts, row states, and read
scalars as nodes, `stored_states.ts` keys states by the structural key of the
definition node, and `COLUMNS_BY_STATE` and the `TODO(parse-once)` sites go.
The rollup insert select, materialized view, and backfill become module
`queryTemplate`s, like detection queries. Each template has list slots for
dimension and state items, plus slots for `where`, the bucket, the cutover,
and the range. The rollup raw read keeps its template, built once per read.
Structural keys of definition nodes determine the rollup target content hash
and the names of indexes, projections, and filter dimensions. These keys
replace rendered SQL and rename each installed rollup target once.
Publication installs and backfills the renamed targets. Packs ship rollups
disabled, so the demo deployment is the only known installation.

## 5. Pack consequences

Under T5, a rollup must be declared where reader chains reach it. The
`core/+/manage/pages` and `core/+/manage/resources` frames import
`@noemata/views/db_statements` and `@noemata/views/clickhouse_cost` directly,
so their resources files will declare `plan_costs`, `statement_plans`, and
`page_plans`. The placement in PR #2687, in the `@noemata` root frame, reaches
only the root frame's importers. The `alert_levels` rollup over
`workflow_readings` binds `frames` separately for each host. Each host
therefore has its own derivation, and one declaration cannot reach them all.
PR #2687 records this gap; it remains open until the host filter moves to
`scope.where` over stored dimensions.

Each pack continues to declare its own binding for a column shared across
packs on one physical table. Installation still occurs once per definition
key. A column that every importer of a base view needs belongs in that base
view's frame. PR #2684's column moves therefore belong in
`@opentelemetry/views/traces` rather than `@opentelemetry/services`.

Resource identities use `<path>#<key>`. Moving an entry retires its old
objects and installs new ones. The demo deployment enables only
`@opentelemetry/services#entry_requests`.

## 7. Order of changes

1. **Expand pack imports.** A resolver script under `apps/dev-cli` builds each
   pack view through the compiler and replaces every omitted import with its
   full table list. The PR resolves names reached twice by hand. This step
   changes no compiler code; validation and unit suites should pass unchanged.
2. **Prune pack imports.** The script's reference scan reduces each list to
   the referenced names; frames with dynamic `from` values keep their lists.
   The PR lists the frames whose exposed tables change.
3. **Explicit imports.** Require `tables` in the schema, implement T1 and T2
   in the compiler, reject omitted imports in migrations, and update the docs,
   overview skill, view README, and frame schema reference. The
   `workflowViewHash` values change in this step.
4. **Bindings.** Implement T3 so every import creates a `ViewRelationNode` that
   records its document. Reduce `reconcile_tables.ts` to a uniqueness check.
5. **Resource bindings.** Implement T4 and T5 with `ResourceNode` and chain
   lookups in compilation. Use reachable
   bindings for advice and analysis, ignore installed objects without a
   reachable declaration, and show bindings in `noemata test` and the user
   interfaces.
6. **Projection items.** T6 over the chain, replacing the same-file rule of
   PR #2773 once that PR is merged.
7. **Pack resources.** The moves of section 5.
8. **Table template slots.** Implement T8 for table paths. Add slots for route
   params, host frame ID, deployment name, and window values. Have the route
   view bind placeholders and `ResourceTable` bind literals. Remove
   `ParameterizedViewRelationNode.scoped` and text inlining.
9. **Rollup nodes.** Build rollup plans, states, and definition keys from
   nodes, then remove the parse-once sites.
10. **Rollup templates and hashes.** Convert DDL, materialized views, and
    backfills to templates. Use structural hashes and rename targets once;
    verify the rename on the demo deployment.

Steps 1 to 3 are independent of 4 to 7. Step 8 needs 4. Steps 9 and 10 need 8.

## 8. Decisions

- **Explicit lists and pruning, both.** Decided 2026-11-06. The full lists
  preserve behaviour; the pruning is a reviewed change per frame.
- **The migration refuses omitted imports.** Decided 2026-11-06. The runner
  continues to process one file at a time.
- **The hash reset is accepted.** Decided 2026-11-06.
- **A resource attaches to the hosting frame's binding, and each import is a
  binding.** Decided 2026-11-06. An importer that declares a resource on an
  imported table gets its own binding. Frames importing that importer can
  reach the resource.
- **Only reachable declarations are read.** Decided 2026-11-06. A plan reads
  a subset of workspace resources and ignores installed objects without a
  reachable declaration.
- **Bare physical reads stay allowed.** Decided 2026-11-06. A `from` that
  names nothing in the view reads a physical table, as before, and reaches
  no resource. Making it an error is a later change.
- **Projection items resolve to a stored column at or above the
  projection's binding, or a physical column.** Decided 2026-11-06.

## 9. Open questions

- **T2 for identical tables.** T2 rejects two imports that expose one name,
  even when both paths reach the same declaration. Compiling every pack view
  finds 187 such names across 12 frames. Each re-exports the same table
  through two `views/*` frames; for example, `traces` reaches `@noemata`
  through both `@noemata/views/spans` and
  `@noemata/views/db_statements`. Step 2's pruning keeps each name in one
  import.
- **Bindings for frames with many imports.** T3 creates one node for each
  imported table in each importer. The compiler currently takes 4,018 import
  contributions across pack frames; the reference scan finds 505 referenced
  by the frame's own files. Step 4 measures the cost of bindings that remain
  after pruning on the compiler workload benchmark.
- **Frames with dynamic sources.** In 32 pack frames, a `from` or `table`
  value is an `@expr/*` object other than a query, usually `@expr/get` or
  `@expr/use_lazy`. The scan cannot identify the tables named by those values.
  Step 2 therefore keeps those frames' full lists unless PR review establishes
  each value's domain. Of the 177 referenced names found outside a view, most
  are names bound by a template caller, such as `facts` or `row`; a few name
  physical tables in documentation examples.
- **Detecting unused tables and non-imported names.** Compilation can detect
  when a `FROM` name is absent from the view and resolves to a physical table.
  Recording that result in the plan and reporting it from `noemata test` are
  follow-ups. So is reporting import names that the frame's files never
  reference from `noemata validate`.

## 10. Related PRs

- **#2687** (refuse resources and workflows files in `+` layers and inline
  `_host_frame_id`): merge first. T4 retains the refusal. Step 7 moves its
  rollups out of the `@noemata` root frame.
- **#2773** (resource entry names as row expressions): merge first. Step 6
  replaces the same-file rule with T6.
- **#2684** (declare each pack resource once): rework after step 7. #2687
  rejects its `core/+/manage` and `core/+/detections` placements. Its column
  moves also need base view frames so every pack can reach the columns.
- **#2774** (command benchmarks): merge as the baseline for the later command
  plan.
- **#2618, #2619, #2635** (declared view and table resources): rebase after
  step 10. Declared objects have no table binding, so their installer must
  follow T8's template rules.
