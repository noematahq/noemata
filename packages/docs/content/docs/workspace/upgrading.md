---
title: 'Upgrading workspaces'
description: 'Recover from upgrade failures and check the conversions supported by each migration.'
---

Run [`noemata upgrade --dry-run`](../reference/cli-commands.md#upgrade) to inspect the proposed file and resource counts. Identical publication and workspace changes share one summary. Add `--verbose` for complete file diffs and resource steps, or `--debug` to include diagnostic logs. Then run `noemata upgrade` to review and approve them. Publication includes existing unpublished workspace edits and repairs. Use `--yes` for approval outside a terminal. Run the command in each workspace, including workspaces connected to an already upgraded deployment.

## Versions

- **Patch releases** (`0.2.0` to `0.2.1`) contain fixes. They change no file format and no database object, so they need no `noemata upgrade`.
- **Minor releases** (`0.2.x` to `0.3.0`) can change file formats, database objects, and shipped packs. Run `noemata upgrade` after installing one. Below `1.0.0`, a minor release can also contain breaking changes that no migration converts, such as a removed view scalar in a pack. The `noemata` changelog ([`apps/noemata-cli/CHANGELOG.md`](https://github.com/noematahq/noemata/blob/main/apps/noemata-cli/CHANGELOG.md)) marks each one with **Breaking**.
- **`noemata@canary`** is the latest build of the next minor release. Migrations convert from one release to the next, so a deployment created or upgraded with a canary build has no supported upgrade path to a later canary build or release.

## Troubleshooting

If a recovery command rejects `noemata.json`, repair the reported configuration fields before retrying it.

### Conflicting local edits

Upgrade reconciles the workspace with the served revision before migrating it. Divergent edits to the same file block the command. Resolve the named paths with `noemata resolve`, preserving any edits you need, then rerun. Remote-only files are retained and tracked deletions are included in the review.

See [Resolving conflicts](resolving-conflicts.md) for path selection and resolution commands.

### Repairing shared files

Repair files in the workspace used for the upgrade. Findings in unchanged files on disk include the absolute file path and the line and column of the invalid value. Findings in files changed by the upgrade, such as migrated files or refreshed pack files, are marked `(upgraded)` and include the JSON pointer when one is available, because the file on disk does not contain the validated contents. Before validation, `noemata upgrade` writes the target build's JSON schemas to `.data/schemas/`, so editors can validate repairs against those schemas. Run `noemata upgrade --dry-run --verbose` again to validate the candidate and inspect the publication diff. Approval publishes the repaired files with the migrations and applies the planned storage changes.

For content supplied by a deployment repository, prepare that repository's target files before running upgrade, for example by replacing workflow overrides with reviewed definitions and explicit versions. The command does not infer the intended semantics or version of custom overrides. Workflow identity moves still require a [workflow-state migration](#workflow-identity-changes).

### Interrupted upgrades

A failed upgrade can leave storage changes or a new revision applied. Resolve the reported failure and rerun the command to finish the workspace upgrade. If workflow retirement failed, repair the named workflow state before retrying.

## Migrations dated 2026-10-26

These scripts preserve literal payloads and run on the reconciled workspace candidate.

| Migration ID                  | Conversion                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `2026-10-26-expression-names` | Rename `@expr/from_secret` to `@expr/secret` and `@expr/workflows` to `@expr/from_workflows`.              |
| `2026-10-26-explicit-enabled` | Add `enabled: true` to complete workflow and resource declarations that omit it. Preserve explicit values. |
| `2026-10-26-row-triggers`     | For input schema versions through 5, move row, cell, and event interactions into their trigger fields.     |

For row-trigger conversions, table and workflow blocks use `row_trigger`, waffle blocks use `cell_trigger`, timeline rail and tall entries use `event_trigger`, and timeline rail labels use `trigger`. Each trigger retains the original `click` or `link` value.

The project-config conversion removes `autostart` and `agents.claude_code.fast_model` after successful publication. Dry runs leave `noemata.json` unchanged.

Keep `.data/packs/` until the upgrade completes. Deployments without published pack manifests use those install hashes to verify their files. Point linked integration packages at the target version before upgrading; preserve the installed files and manifests for the command to compare.

### Links without a source version

For a table in input schema versions through 5, `link` specifies a row interaction. In current files, `link` specifies a panel-title link, and row interactions use `row_trigger`.

After another workspace upgrades the deployment, an unpublished file may lack enough version information to distinguish those meanings. This includes untracked files and edits to tracked files whose published base stayed unchanged during the shared upgrade. The command reports that the interactions have no recorded source version.

1. Save the named file outside the workspace. For a tracked file, restore its published version with `noemata resolve --discard <path>`. Move an untracked file out of the workspace.
2. Run `noemata upgrade` to complete the workspace upgrade.
3. Reapply the saved edits in the current format. Put table row links under `row_trigger.link`; keep intended panel-title links under `link`. Validate the restored files before publishing.

### Workflow identity changes

The command refuses these layouts before writing:

- Nonempty inline `workflows` in `.frame.json` or `.frame.overrides.json` files. Moving them to `.workflows.json` changes workflow references.
- Docker packs under `@frames/@noemata/integration-docker/`. Moving them to `@frames/docker/` changes workflow references.

These conversions require a dedicated workflow-state migration. Pause the deployment's schedulers and migrate references, schedules, payloads, continuation hashes, and alert state together. Renaming files alone does not preserve that state.

### Other unsupported inputs

Removed template references, incompatible SQL interpolation, unsupported authentication configs, and custom files that fail validation need manual repair or a dedicated migration script. Use [the shared-file repair procedure](#repairing-shared-files) for published content. Resolve authentication policy explicitly before retrying commands that reject the project configuration.

## Migrations dated 2026-10-27

`2026-10-27-frame-vocabulary` converts typed authored fields and resource metadata. It preserves expression literals, view literals, custom SQL, template logic, and external scripts.

| Input                                                                       | Conversion                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@block/frame` and object references in `@block/context.frame`              | `id` becomes `route`; `instance_id` becomes `frame_id`.                                                                                                                                                                              |
| Link blocks, tab links, panel-title links, and row/cell/event trigger links | The `frame` arm becomes `route`, with `id` renamed to `route`. The `frame_instance` arm becomes `frame_id`, with `id` renamed to `frame_id`. Shorthand values remain shorthand.                                                      |
| Detection declarations and workflow template bodies                         | `observed_frame` becomes `observed_route`.                                                                                                                                                                                           |
| Literal arrays passed to `@expr/command`'s `resource/analyze`               | Resource `host` becomes `frame_id`; execution `route_instance_id` becomes `frame_id` and `frame_route_instance_id` becomes `query_frame_id`. Expression-produced arrays require explicit repair.                                     |
| Resource ledger format 2                                                    | Format 3 records `frame_id` in place of `host`. Object names, expressions, backfill progress, and materialization and retirement timestamps are preserved. The resource installer updates comments for declared columns and rollups. |

Ledger conversion is previewed in memory and applied under the resource installation lock. A ledger changed after planning to anything other than the staged result makes the command fail before overwriting it. Keep old builds and resource writers stopped after a failed application; rerun the upgrade to complete it. Do not drop resource objects or delete ledger files to bypass a format error.

### Workflow drain requirement

Workflow migrations can change workflow definitions and saved state. Finish active runs before upgrading, and stop runners so they cannot write incompatible state during the upgrade.

1. Let active runs finish on the previous build. Stop every process that runs workflows against this deployment, including local and ad-hoc runners. Do not disable workflow declarations as a drain mechanism: disabling can retire alert state.
2. Run `noemata upgrade --dry-run --confirm-workflows-stopped`. Without the flag, the dry run prints the plan and fails as the upgrade would. The plan lists workflow refs whose detectors are still building baselines. The upgrade discards their saved progress, and each detector builds its baseline again on the new build before recording anything.
3. Run `noemata upgrade --confirm-workflows-stopped`. Workspaces with pending migrations for `.local` workflows also require the flag after the shared deployment upgrades. The flag confirms that all runs finished and every runner is stopped; the CLI does not stop remote processes or verify that runners are stopped. The CLI clears saved initialization progress after upgrading deployment storage and before publishing.
4. Keep runners stopped through retries, then start compatible builds after the shared upgrade completes.

The vocabulary migration preserves completed schedule positions and saved state. Detector version changes described below reset saved detector state on the next run. Workflow names must be unique per owner, including files under `+/`. A collision requires an explicit rename and workflow-state migration; the command does not invent names or reset state.

### Custom queries and historical telemetry

Review custom SQL, template logic, generated links, and external scripts for the vocabulary changes above. Upgrade does not analyze these dependencies. Confirmed migration conflicts include an editor location (`path:line:column`) and the required repair. Validation failures block publication. Update external uses of `noemata test --frame` to `--route`, and `--case` objects to use `route`.

Choose column replacements by meaning. In detection results, the old `FrameId` identifies the workflow's frame; use `WorkflowFrameId` for that meaning. The current `FrameId` identifies the observed subject. `ObservedFrameId` becomes `FrameId`, `ObservedRoute` becomes `Route`, and `Subject` becomes `SubjectFrameId`. Catalog `FrameRoute` becomes `Route` and `Owner` becomes `OwnerFrameId`. Resource analysis `Host` must be reviewed: ownership above `/+/` differs from the resources file's frame. Its owner column is `OwnerFrameId`.

Refresh unedited installed packs through the upgrade command. Repair custom queries and template logic explicitly. Include repairs in the reviewed upgrade even when a format 2 ledger prevents ordinary publication.

Accept the telemetry cutoff: records, query logs, and resource-use points written with old attribute names remain stored but are absent from built-in views that read the new names. Upgrade does not rewrite raw telemetry or add dual-format queries. The browser's recent-frame list starts empty under its new storage key; browser drafts remain separate.

### Detector rollup migration

`2026-10-27-detector-rollups` removes `component_store` and `source_retention` from direct changes-detector declarations and increments their workflow version once. Updated shipped burn-rate workflows use SLI measures and version 2. After pause and drain, the next run at the new version clears the saved detector state, including checkpoints, cursors, and alert state. This reset is part of the upgrade; it does not preserve open alert state across detector versions.

Custom burn-rate detectors must select or define an SLI measure on their source table, replace `bad` and `total` with `sli`, remove retired storage fields, and increment the workflow version. The command refuses to infer an SLI from arbitrary SQL. For templates and overrides with retired storage fields, prepare explicit replacements or a dedicated migration that increments every affected workflow's effective version. Do not reset unrelated workflows. Retired component payloads remain stored. The command does not delete them, drop their tables, or remove infrastructure.

### Table column subtitle migration

`2026-10-27-table-column-subtitles` renames `description` to `subtitle` on value columns of `@block/table` and `@block/kv`, including columns under `@block/kv` sections and in template declarations. It converts files at schema version 14 or earlier. In those files, a value column's `description` is the per-row line beneath the cell value. In schema version 15, a column's `description` is a header tooltip, and `subtitle` holds the per-row line. Template and block columns are unchanged.

The command refuses a column that sets both `description` and `subtitle`. Keep one of them, then rerun the upgrade. Columns built by expressions or template logic are not converted; rename their `description` by hand.

## Migrations dated 2026-11-03

### View parameter migration

`2026-11-03-view-parameters` converts frame files to the view format with parameterized tables. It recognizes a frame whose `view` carries `where` or `with`, or whose imports carry `disable_auto_scope`, `overrides`, or `params`, at schema version 15 or earlier; a frame without these fields is unchanged.

- An import's `disable_auto_scope` moves onto each table the import lists: the `tables` list becomes a map whose entries set `disable_auto_scope: true`. An import that opts out without listing its tables is refused; list the tables it takes, then rerun.
- `view.where` moves into each import's `where` and into the `where` of each table that reads a physical table, AND-combined with an existing one. A table whose `from` names a table of the view, or a table an import lists, inherits the predicate from that base and is left unchanged. A `where` written as a `{ sql, parameters }` object keeps its bindings; a name the view's `where` and a table's `where` bind to different values is refused.
- `view.with` moves into each import's `with` and into the `with` of each table that reads a physical table, by the same rule. A name a table or import already defines is refused; rename one of the two, then rerun.
- A table whose `from` names no table of the view is refused when an import omits `tables`, because the upgrade cannot tell a physical table from one the import carries. List the tables each import takes, then rerun.
- An import's `overrides` or `params` is refused. An override that set a scalar read by a `where` becomes a `parameterized_table` in the defining frame and a `tables` map entry that binds it; an override that changed other fields becomes a derived table. Import `params` become a `where` on the import with the route param's value written in.

A derived table that redefines a scalar its base defines is reported by validation after the upgrade. Give one of the two definitions another name, or declare the base as a `parameterized_table` and bind the scalar in `params`. A base scalar named after the physical column it wraps, such as a `coalesce` over `EventName`, stops a derived table from filtering on the column; rename the scalar in the base.

## Migrations dated 2026-11-06

### Explicit import tables migration

`2026-11-06-explicit-import-tables` checks frame files at schema version 15 or earlier for imports that omit `tables`. An import must list the tables it takes, because an import no longer takes every table of the imported view. The upgrade refuses a frame with such an import and names the import, because it reads one file at a time and cannot list the imported view's tables. List the tables the import takes in `tables`, then rerun the upgrade. A frame whose imports list or map their tables is unchanged. An override file may still change an import's `where` or `with` without `tables`.

After the upgrade, validation reports `duplicate_table` when two imports of one frame take the same name, or when a table of the frame has the name of an imported table. Remove the name from one import's `tables`, take it under another name with a `tables` map entry, or rename the local table.

## Migrations dated 2026-11-07

### Resource override relocation

`2026-11-07-resource-override-bases` relocates entries from a `*.resources.overrides.json` file when its base `*.resources.json` file is absent. For each key under `resources`, the upgrade searches the override's pack directory (`@frames/@<pack>/` or `@frames/+/` for the core pack) for the declaring `*.resources.json` file. For an override outside a pack, it searches the whole `@frames/` tree. The upgrade preserves each entry, including its `enabled` setting and rollup `variants`, in the declaring file's `.overrides.json`. Existing target overrides keep their text; new overrides receive a `$schema` relative to their directory. The upgrade removes the old override after moving all entries. Overrides whose base file exists remain unchanged.

The upgrade reports the affected entry and requires manual resolution when:

- no `*.resources.json` file in the search scope declares the key: move the entry into the override of the file that declares the resource, or remove it;
- several files declare the key: move the entry into the override of one of them;
- the target override already sets the key to other values: keep one of the two entries;
- the old override has a top-level key other than `$schema` and `resources`: move each entry by hand.

After resolving the reported entries, rerun the upgrade. The review lists removed and added override paths before approval.

### Resource reference migration

`2026-11-07-resource-references` converts resources files and their overrides files in which a projection or rollup names a `column` entry of the same file. Earlier builds read such a name as the entry; current builds read it as a physical column or a view scalar. A file whose projections and rollups name no column entry is unchanged.

- A projection's `order_by` or `columns` item that names a column entry becomes the entry's `expression`. The projection stores the same stored column, so its installed name does not change.
- A rollup dimension that names a column entry becomes `{ "as": { "<key>": "<expression>" } }`. The rollup's content hash changes, so publication installs and backfills a new target and retires the old one.
- The column entry stays in the file. An enabled projection still needs it enabled.

The command refuses a name it cannot replace with an expression over the same table alias: a column entry installed by `use`, a column entry whose `expression` is not text or comes from the base file, a column entry on another table alias, and a rollup dimension whose key is not a valid scalar name. Write the row expression in place of the name, then rerun. An overrides file converts only names of the column entries it declares itself. An override entry that omits `table` or `from` takes the alias from the base file, so the command compares aliases only when both entries set them; publication refuses a converted item that matches no column entry. Template files are unchanged; validation reports a name that no longer resolves.

## Migrations dated 2026-11-16

### Case lookup migration

`2026-11-16-case-lookup` converts `@expr/case` and `@block/case` inputs in schema version 15 or earlier from the form `{ "<key>": { …cases, "default": … } }` to `{ "lookup": { "from": { "@expr/get": "<key>" }, "cases": …, "default": … } }`. In the old form, a `null` or missing value selected the `"false"` case, or the `"0"` case when there was no `"false"` case. The migration copies that case to the lookup's `null` case. Inputs that already use the `lookup` or `when` form are unchanged.

## Migrations dated 2026-11-24

### Foreach block migration

`2026-11-24-block-foreach` converts `@block/for` blocks in schema version 15 or earlier to the `fragment` variant of `@block/foreach`. The migration renames `each` to `from` and maps `as` and `index_as` to `as: { "row": …, "index": … }`. Omitted keys default to `item` and `index`. A string `each` becomes a one-element array because `from` reads strings as table names. The child block stays unchanged.

The command refuses a block that sets both `@block/for` and `@block/foreach`. Keep one of them, then rerun the upgrade. A `@block/for` without `each` is unchanged, and validation reports it.

## Migrations dated 2026-12-10

### Metric log default migration

The `@clickhouse` pack enables `metric_log_current`, which reads `system.metric_log`, and disables `metric_log`, which reads `merge('system', '^metric_log(_[0-9]+)?$')`. Migration `2026-12-10-metric-log-current-default` preserves an override's selection when it sets `enabled` on `metric_log`, `metric_log_all`, or `metric_log_current`. For entries whose `enabled` value the override leaves unset, the migration writes the previous default when that default changed: `true` for `metric_log` and `false` for `metric_log_current`. For example, an override that only disables `metric_log_all` continues to read `metric_log`. Writing these defaults preserves the override’s previous selection as the pack defaults change. The migration leaves other files and overrides unchanged.

Without an override that changes these entries, the workspace reads `system.metric_log`. Rows written before the last ClickHouse schema upgrade are excluded from server metrics views. To include them, run `noemata resource enable @frames/@clickhouse/views/metrics/system_logs.resources.json#metric_log` and `noemata resource disable @frames/@clickhouse/views/metrics/system_logs.resources.json#metric_log_current`.
