# Writing workspace upgrades

- Put concrete conversions under `apps/noemata-cli/src/upgrade/migrations/`.
  Prefix each migration with the next four-digit integer and a descriptive name,
  such as `0006_detector_rollups.ts`. Append new numbers; never renumber existing
  migrations. Group related file conversions, state conversions, and diagnostics
  in one numbered directory, such as `0005_frame_vocabulary/`.
- Keep reusable JSON and fragment traversal utilities in `upgrade/helpers/`.
  Keep orchestration, validation, locking, and completion bookkeeping at the
  `upgrade/` root. Keep migration-specific logic in its numbered entry.
- Register authored-file conversions in `migration_registry.ts` in numeric order.
  A `file` script converts one file and keeps its path. A `files` script
  receives the workspace file list and may add or remove files. Staging runs
  workspace scripts once after file scripts, using the workspace completion;
  it records removed paths as deletions against their bases. Use a `files`
  script when a conversion depends on other files, such as the declaration for
  a moved entry.
  Keep recorded migration IDs stable independently of filenames. Preserve released
  IDs and implementations; fix a released migration with a new numbered entry.
  Pair file and state work under one migration ID when both are required for the
  same compatibility change. Add state operations only for concrete stored formats.
- Run config conversions before strict config parsing. Stage file conversions
  and preview state conversions before approval; apply state writes under the
  resource lock after approval. Numbers order compatibility changes; execution
  phases determine when each part runs. `0001_project_config.ts` is idempotent
  config preparation outside the file registry.
- State which input formats the script recognizes and which it rejects. Use
  structural checks in addition to schema versions: unreleased builds can share
  a version while their schemas differ. Preserve user literals and formatting.
  Report confirmed unsupported structures and required actions when a conversion
  needs user intent. Use `AuthoredFileError` with the authored JSON path; the runner
  resolves it against the original workspace file and prints `path:line:column`.
  Do not infer repair needs from keyword or regular-expression scans of SQL,
  template logic, aliases, or external scripts.
  When a field changes meaning, establish its input version from workspace
  completion, revision ancestry, and tracked content. A matching base hash does
  not identify when a local edit was authored. Refuse conversions when the
  available records cannot distinguish the meanings. Files matching the served
  bytes use the served schema version. Do not transform files whose hashes match
  the freshly installed target pack.
- Use `editAuthoredFragments` for fragment migrations. It calls `analyzeFragments`
  on raw authored JSON, skips data positions, and applies child edits before
  parent edits. It also visits the fragments in the `block` cells of literal
  `@block/md` text, workflow `guide` text, and `.md` files; `path` and `set`
  are relative to the cell's JSON, and the text outside that JSON is unchanged.
  It relocates an `AuthoredFileError` thrown for a cell to the Markdown text. Treat `templates.<kind>` as declaration maps, including templates
  named `literal`. Use `editAuthoredJSON` for direct declaration checks and edits.
  Keep runtime reference normalization out of migration input.
- `SourceDocument` establishes authored contexts before descending into
  literal payloads and declaration maps (see `dev-docs/document-analysis.md`).
  Migrations still walk raw authored JSON. Share the traversal with migrations
  only when it preserves historical source values.
- Reconcile the workspace with the served revision using publication conflict
  rules, then migrate one staged candidate. Include existing unpublished edits
  and repairs in the proposed publication; keep local files and project config
  local. Reject unresolved conflicts before deployment writes.
- Show the complete publication diff, workspace changes, resource steps and state
  effects before asking for approval. Dry runs stop at this review. Require
  `--yes` to apply outside a terminal. Recheck file hashes, checkout bases, config and head
  after approval; reject a changed input instead of publishing an unreviewed plan.
  Compare the reviewed resource steps with the plan under the installation lock.
- Keep deployment-specific file preparation and infrastructure rollout in the
  deployment repository. Prepared overrides are ordinary workspace edits. Do not
  encode demo workflow names or infer a custom workflow version in the CLI.
- Make every operation idempotent. Completion is recorded only after success.
  A crash after DDL or publication can cause a retry. Test partially applied
  input as well as repeated execution on fully upgraded input.
- Keep deployment completion in the revision's cumulative `migrations` field.
  Every publication inherits that field. Use the existing head compare-and-swap
  to activate completion with file changes. Reject unknown IDs when upgrading
  with an older script set. Keep workspace completion in `.data/upgrade.json`;
  another checkout still needs its local scripts after the shared upgrade.
- Keep schema compatibility separate from migration completion. Raise the
  schema version and oldest-served bound when old builds would misread files or
  discard required revision metadata. Follow the schema-version rules in
  `AGENTS.md`; regenerate snapshots through `pnpm all`.
- Stage and validate files before applying DDL. Read the deployment through
  `withProjectDeployment({ reads: 'publishing' })`, which accepts older authored
  schema versions without interpreting their files. A change to the physical
  revision/head layout needs an explicit reader for that layout before ordinary
  publication APIs can be used.
- Use `ProjectDB` and the existing coordinator/resource installer for database
  changes. They use the authenticated user's credentials. Reuse
  `upgradeDeploymentStorage` for file-store schema changes. Do not introduce an
  instance-identity connection, provision services, or change infrastructure.
  Keep state mutations out of dry-run paths. Dry runs check grants required by
  resource steps. They do not prove that the user has the write grants required
  for storage upgrades or rollback DDL.
- Stage resource ledgers with `stageResourceState`. Preview against its memory
  layers; apply the conditional writes under the publication resource lock before
  the current installer reads them. Preserve physical object names and progress.
  Activate the migration ID only with the successful revision; test retries after
  partial state writes. Keep ordinary publication strict about ledger formats.
- For workflow hash changes, require `--confirm-workflows-stopped` after the plan is
  shown, in a dry run too, and again on application. List workflows with saved
  initialization progress in the plan. On application, clear that progress after
  the storage upgrade and before publication. Initialization records nothing, so
  each detector builds its baseline again.
  The flag confirms that all runs finished and every runner is stopped; it does not
  stop services. Do not treat a local config flag as proof that remote runners stopped.
- Convert typed vocabulary fields only. Document the changes that users must
  review in custom SQL, template logic, and external scripts. Check changed column
  meanings separately from renamed columns. Document telemetry cutoffs without adding fallback readers.
  Document detector version bumps as resets of checkpoints, cursors, and alert
  state on the next run. Require an explicit SLI choice for custom burn-rate SQL.
- Prefer additive storage changes compatible with active readers. A destructive
  change or workflow-state move needs a defined scheduler pause or lease protocol
  before it can ship. Moving a workflow ref also requires moving its schedule,
  payloads, stored ref, continuation hashes, and alert state. Refuse unsupported
  moves; never silently reset workflow state.
- Refresh only selected packs already installed in each location. Use recorded
  or published pack manifests to distinguish upstream changes from edits. Keep
  edits and validate the resulting files. Fail on unresolved integrations. Do
  not install newer npm packages or execute integration host edits during upgrades.
  Keep a legacy `.data/packs/` manifest until upgrade finishes. When a deployment
  lacks a published manifest, borrow local hashes only if every recorded file
  matches the served bytes. Publish the refreshed manifest for a managed pack
  so another checkout can upgrade independently. Refuse a mismatched base. Link integrations to the
  intended target commit before running upgrade; preserve the old installed files
  and manifests until the command refreshes them.
- Resolve retired project options in memory before strict config validation.
  Write config conversions only when applying the successful upgrade; dry runs
  leave `noemata.json` untouched. Preserve its hash
  for the conditional write. Authentication changes require an explicit policy.
- Keep browser execution outside this runner. Browser drafts remain separate;
  compatible clients reload and resolve their drafts after the CLI upgrade.
  Add a browser execution path only with an authenticated host and the same
  migration, validation, and completion semantics.
- Test no-op and dry runs, failure before publication, stale-head rejection,
  local edits made during application, recovery after publication, multiple
  workspaces, unknown IDs, and ordinary publication after an upgrade. Add
  fixtures for each supported historical shape. Run `pnpm all` and relevant
  tests, update command docs and the shipped overview, and include a changeset.
- Keep the CLI reference focused on command behavior that applies across
  migrations. Document each migration's input versions, conversions, refusals,
  and recovery steps in [the upgrade guide](../packages/docs/content/docs/workspace/upgrading.md).
  Link actionable errors to the relevant recovery section. Keep exact input/output
  fixtures beside the script.

## Upgrade rehearsal

- Run `pnpm upgrade:history` from the repository root. It takes about 75 seconds.
  The script uses the ClickHouse version configured for a new project and installs
  that version when it is absent. Pass a binary path to use another version. The
  script starts a private loopback server with embedded Keeper, allocates ports,
  and deletes its temporary databases and files on exit. It does not connect to
  a configured deployment.
- `pnpm pre-push` runs the rehearsal when the diff touches a path in
  `UPGRADE_HISTORY_INPUTS` (`apps/dev-cli/checks/upgrade_history_inputs.mts`).
  The paths cover the upgrade command and migrations, schema version files, and
  the rehearsal scripts. `pnpm version-packages` runs the rehearsal before
  `changeset version`.
- The sources are `sources` in `apps/noemata-cli/src/upgrade/testing/history_rehearsal.ts`:
  commit `6368d78ae4`, published as the last canary before the first release, and
  the tag of every minor release from `noemata@0.2.0`. Add the tag of a minor
  release to `sources` after `pnpm release:publish` creates it. Fetch a missing ref with
  `git fetch origin --tags`. The canary commit exists only in the development
  repository. A checkout without that commit, such as a clone of the public
  repository, skips the canary source and rehearses the releases.
- For each source, the script extracts the integration sources at the ref and
  links `@noemata/integrations` and `@noemata/integration-docker`. It installs
  the packs with that build's schema version, then seeds the revision through
  storage APIs without recording migrations, as `noemata init` did at that
  build. The script then relinks the packages to the target checkout. The
  rehearsal reconstructs stored inputs; it does not execute old binaries.
- The upgrade refuses an import that omits `tables`. The fixture supplies the
  table list from the matching current integration import, as the upgrade guide
  instructs operators to do.
- Check dry-run file hashes, head, and DDL. Apply the upgrade and repeat it. Render
  a frame against a seeded table. Verify resource installation, data and workflow
  state preservation, the plan entry and discarded progress of an initializing
  detector, publication of reviewed drafts, and a second checkout after the shared
  upgrade. Include custom historical files outside pack directories so pack refresh
  cannot hide missing scripts.
- Keep explicit refusal tests for inline workflows and the legacy
  `@frames/@noemata/integration-docker/` directory. Both moves change durable workflow refs.
