# Managed pack files and the `enable` and `disable` commands

Status: implemented; steps 1 to 5 of the implementation sequence are on
`main`. Decisions recorded 2026-10-19. This document describes the design for the
`noemata {workflow,resource,connector}
{enable,disable}` commands and the PR sequence. The `+/manage` pages
(noematahq/noemata-internal#2261 on noematahq/noemata-internal#2275) depend on these commands.

## Problem

The commands update `/<kind>/<name>/enabled` with `jsonc-parser`. The target is
the base file (`*.workflows.json`, `*.resources.json`, or `*.connectors.json`)
or its sibling override file (`overlayPathFor` in
`packages/frames-store/src/file_kinds.ts`). Pack base files must retain their
installed contents, so commands need to write overrides for pack files. Current pack membership data is available only to the CLI:

- The CLI records pack membership in `.data/packs/<pack dir>/.pack.json`
  (`apps/noemata-cli/src/init/frame_pack_paths.ts`). `.data` is machine-local
  (`packages/cwd/src/shared/file_store/machine_local_path.ts`), so no layer
  serves it, and the server opens a command's store from the request's layers
  (`packages/noemata-api/src/server/api/commands/register_command_routes.ts`).
- The `@` prefix identifies shipped pack directories. A pack from an npm
  package installs at `@frames/<id>/`, and user files inside a pack directory
  (a concrete route, an overlay, a sibling frame) are the user's
  (`apps/noemata-cli/src/init/pack_gitignore.ts`).
- Every draft accepts every publishable path. `LayeredWorkingDirectory.mutate`
  refuses only machine-local paths and paths no layer accepts
  (`packages/cwd/src/shared/layered/layered_working_directory.ts`). An edit of
  a managed pack file lands in every host and is reverted by the next integration install
  (`resolvePackFileAction`, `apps/noemata-cli/src/init/pack_divergence.ts`),
  or, in a store draft, becomes a publication conflict with the next pack
  upgrade.
- The CLI and server command hosts expose a `FrameStore` only, and
  `openLayeredFrameStore` discards the working
  directory it lists
  (`packages/frames/src/shared/store/open_layered_frame_store.ts`).
- When an override names an entry that the base no longer defines,
  `mergeWorkflowDefinitions` creates an incomplete entry
  (`packages/frames/src/shared/override/merge_frame_definition.ts`). The merged
  file fails validation. `FrameStore.listEffectiveWorkflows` then omits every
  workflow in that file. A pack upgrade that removes an entry can therefore
  stop all workflows in a file with an `enabled` override for it.
- The browser reads and writes against a pinned revision. The mutate route
  checks `ifMatch` against the draft based on that revision
  (`packages/noemata-api/src/server/api/working_directory/register_working_directory_routes.ts`).
  A write can pass after the head moves and later conflict during publication.
- Base and override can both set `enabled`. The override wins
  (`merge_frame_definition.ts`), and the catalog row carries the merged value
  and the base path (`packages/frames/src/shared/catalog/workflow_catalog.ts`).
- Pack files are publishable (`PUBLISHED_FILES` excludes no pack path). On
  `fs.remote` with `disk: true`, the integration install and disk updates
  (`packages/deployment/src/storage/disk_updates.ts`) write them, against two
  independent base records. Whether pack files are deployment content or
  binary content is undecided.

## Decisions

Decisions recorded on 2026-10-19:

1. **Publish a pack manifest as the record of membership.** Reuse the CLI's
   `.pack.json` shape (`integrationId`, `files` with `path` and `sha256`), with
   one added field, `version`. The integration install writes it to
   `@frames/<pack dir>/.pack.json`. The copy under `.data/packs/` stays the
   CLI's private base record.
2. **Add an optional `provenance` field to the six authored kinds**:
   `{ integration: { id } }`, stamped at install like `$schema`. Absence means a
   user file. The field is informational; the manifest decides.
3. **Decide by the published manifest.** Commands read no project config. A
   file that a published manifest lists gets the override; every other file
   gets the base.
4. **Defer the decision on pack files as deployment or binary content.**
   Validation will report a managed file whose hash differs from the manifest as
   an error.
5. **Let validation guard managed files.** The mutate route will accept writes.
6. **Report stale override entries separately**, without failing the file. An
   entry is stale when it sets only `enabled` for a name the base does not
   define. Validation reports it as a warning.
7. **Fail browser commands when their revision is behind the head.**
8. **Commands change files only.** Each command reports the file it changed and
   whether the entry takes effect now or on publish. It never publishes.
9. **Exclude local-only disables of shared entries.**
10. **Fail on `StaleContentError`.** Do not retry.
11. **Keep change propagation in the working directory.** Disk drafts
    report every write through the watcher. Propagation between instances for
    DB-backed drafts is a separate task.
12. **Use a ref argument**, `<path>#<name>`, for all three kinds.

## Design

### Published pack manifest

`@noemata/frames-store` gains `pack_manifest.ts` with the file name
`.pack.json`, the `PackManifest` type (`integrationId`, `version`, `files`),
its schema, and `packManifestPathsOf(path)`: the candidate manifest paths for a
workspace path, one per ancestor directory under `@frames/`. Pack directories
can be nested, so a lookup tests each ancestor against the tree.

The installer (`apps/noemata-cli/src/init/install_frame_packs.ts`) records
`version` in the `.data` manifest in `recordPackBase`. `syncPackFiles`
(`apps/noemata-cli/src/init/sync_pack_files.ts`) copies that manifest to
`@frames/<pack dir>/.pack.json` and writes the pack's generated `.gitignore`
in one pass over the pack directories. It runs where the `.gitignore` sync ran:
in `installIntegrations`, for every materialized pack, including the
installs of `noemata integration watch`. `removeFramePack` deletes the
published copy with the pack. A `.data`
manifest without `version` is not published until the next install rewrites
it. The published copy is not in its own `files` list. The `.gitignore` lists
it with the other installed files.

`version` is the package version for an integration from a package, and the
CLI version (`getCliVersion`) for the integrations and core pack the CLI ships.
The shipped `@noemata/integrations` package keeps the version `0.1.0`. The
manifest's `sha256` is computed after `$schema` stamping, so it equals the hash
of the installed bytes. The file tree (`hashFileContents`,
`packages/cwd/src/shared/file_system/file_hash.ts`) and the manifest both use
SHA-256 hex.

`FRAME_STORE_SCOPE` (`packages/frames/src/shared/store/frame_store_scope.ts`)
includes `@frames/**/.pack.json`. `FrameTree` gets a `packs` map keyed by
manifest path, next to `overlays`, so a manifest is never a route. The store
parses and caches manifests and exposes `packOf(path)`. The method returns
the nearest manifest that lists `path` as `{ manifestPath, integrationId,
version, sha256 }`, or `null`. It throws `PackManifestInvalidError` for a
manifest that does not parse.

### Validation of managed files

`FrameStore.validateAll` records, for every manifest in the tree and every
file it lists, one of two errors keyed to the file's path: `PackFileModified`
when the tree holds the path at another hash, and `PackFileMissing` when the
tree does not hold it. Both messages name the pack, and the message for an
edited file names its overlay when the file's kind takes one. A manifest that
does not parse is an error keyed to its own path. The check reads no file
contents besides the manifests. A listed local file is exempt from the missing check when the store omits
local files (`local: false` or `localPaths` is set). This exemption applies
even when `localPaths` does not name the file, because another checkout or a
browser draft publishes without the installing checkout's local files. Scoped
validation (`only`) reads manifests that could list a selected path. It reports
an invalid manifest whenever that manifest could govern a selected path, even
when the manifest itself was not selected.

`resolveAffectedTargets` selects changed manifests and changed or deleted files
listed by a published manifest, including Markdown files. `noemata validate`,
the dev server, and publication validation
(`packages/deployment/src/publication/validate_publication.ts`) report these
errors. An integration update from an installed checkout passes because it
publishes each manifest with its files.

On `fs.remote` with `disk: true`, the integration install and disk updates still rewrite pack
files in turn (see the last problem above). Each writer writes the manifest and
the files from one source, so the check holds except between the two writers.
The decision on pack files as deployment content remains open.

### Stale override entries

An overlay can add an entry under a name the base lacks; the merge takes such
an entry whole. An entry that sets only `enabled` for a missing name cannot add
anything, so it is stale (`isStaleOverrideEntry`,
`packages/frames/src/shared/override/stale_override_entry.ts`). The workflow,
resource, and connector merges skip stale entries. The `apply*Overlay`
functions (`packages/frames/src/shared/override/apply_overlay.ts`) record them
on the merged document as `staleOverrideEntries`. `validateAll` reports one
`stale_override_entry` warning per stale entry on the base file. The message
names the overlay and the entry's pointer in it. The other entries of the file
load and run as before. An added entry with other fields is still validated as
a complete entry. The commands refuse to create an override for a name the
base does not define, so this warning appears only after a pack upgrade
removed or renamed an entry.

### In-file provenance

The six authored file kinds (`frame`, `page`, `templates`, `workflows`,
`resources`, `connectors`) accept an optional `provenance` field, an external
variant with one arm, `{ integration: { id: string } }` (`provenanceSchema`,
`packages/frames-schema/src/document/provenance.ts`). Overlays do not take it.
`withSchema` in `install_frame_packs.ts` becomes `withInstallStamps` and sets
`$schema` and `provenance` in one rewrite, replacing a `provenance` the source
pack carries. The field carries no version, so a release that changes no file
rewrites no file. Adding an optional field to served schemas changes the
generated schemas; while no release serves the current `schema_version`,
`pnpm all` rewrites that version's snapshot, and a bump with a `minor`
changeset is needed only once a release serves it. The field is not read by
the commands; it is for readers of a single document, such as an editor
banner.

### The commands

`packages/frames/src/shared/commands/` holds `enabled_specs.ts` with six specs
(`workflow enable`, `workflow disable`, and the same for `resource` and
`connector`), each taking one positional `ref` and an optional `revision` like
the list specs. Each spec carries its `kind` and the `enabled` value it sets,
and `ENABLED_KINDS` maps a kind to its entries key and whether a change applies
on publish. `enabled_commands.ts` has one function
`setEnabled(store, directory, spec, context)`, and `enabled_command.ts` has the
factory a host registers it with, given how the host opens its workspace:

1. Split `context.args.ref` into `path` and `name` at the last `#`
   (`parseEntryRef`, which the workflow ref helpers use too). List the
   kind's catalog for `path` and take the row whose `Ref` is the ref. Fail with
   `CommandFailedError` when the file fails to load (with its error) or has no
   such entry.
2. When the row's `Enabled` already equals the requested value, report it and
   write nothing. The result has `changed: false`.
3. Choose `overlayPathFor(path)` when `store.packOf(path)` is not `null`, the
   base file does not define the entry, or the overlay already sets `enabled`
   for the entry. Otherwise, write to `path`. The pointer is
   `/<kind>/<name>/enabled`.
4. Read the target at the hash of its entry in the store's frame tree. A read
   that finds different contents fails with `409`. When the target exists,
   apply `modify` from `jsonc-parser` with two-space indentation and write with
   `ifMatch: hash`. When the target is an override that does not
   exist, write a new document holding `$schema` (the base's `$schema` with the
   override schema file name, `overrideSchemaFile` in `file_kinds.ts`) and the
   single entry, with `ifAbsent`. A `StaleContentError` fails the command with
   `409` and a message to re-run it.
5. Report the path written, the pointer, whether a file changed, and whether
   the entry applies now (a workflow or connector in a `*.local` directory,
   `isLocalPath`) or on publish (every other file, and every resource).

`openFrameWorkspace` (`packages/frames/src/shared/store/open_layered_frame_store.ts`)
returns a `FrameWorkspace`, the store with the `LayeredWorkingDirectory` it
reads; `openLayeredFrameStore` returns its store for callers that only read.
Each host gains `workspace(...)`. `assertPinnedAtHead(revision, readHead)` in
`packages/frames/src/shared/commands/pinned_head.ts` holds the head check that
the server and browser hosts run before a write:

- **CLI** (`apps/noemata-cli/src/commands/registered_commands.ts`): one open of
  the checkout serves `frameStore()` and `workspace()`. The layer of supplied
  files above the checkout draft is wrapped with `readOnly`
  (`@noemata/cwd/file_layer/read_only`), so a write reaches the disk.
- **Server** (`packages/noemata-api/src/server/api/commands/server_commands.ts`):
  `createServerCommandHost` builds `frameStore(revision)` and
  `workspace(revision)` from the request's layers (`apiRequestFileLayers`).
  `workspace` compares a pinned revision with `history.headID` and fails with
  `409`: "The workspace is at revision X, the deployment is at Y. Refresh and
  run the command again."
- **Browser** (`apps/noemata-app/src/browser/commands/use_browser_command_host.ts`):
  `workspace(signal)` returns the workspace's `LayeredWorkingDirectory`
  (`WorkspaceContextValue.directory`), so a write goes through the mutate route
  and the change stream. It performs the same head check against
  `GET /internal/deployment/head` when the pin is set. A
  command whose `revision` differs from the pin runs on the server, like a list
  command.

The CLI registers the six specs like the list specs, outside the `connector`
and `resource` legacy switch groups. The server adds them to
`createServerCommands`. The browser adds them to its registry.

## Implementation sequence

The implementation steps are stacked on this design doc's PR
(noematahq/noemata-internal#2286). Design changes are recorded here and carried up the
stack.

1. **Published pack manifest.** `pack_manifest.ts` in `@noemata/frames-store`;
   `version` on the manifest; the integration install writes and removes the published copy;
   pack `.gitignore` lists it; `FRAME_STORE_SCOPE`, `FrameTree.packs`, and
   `FrameStore.packOf`. Tests: `sync_pack_files.test.ts` for the published
   copy, a store test for `packOf` with a nested pack
   directory. Docs: `packages/docs/content/docs/workspace/ownership-and-git.md`
   and the `noemata-overview` skill name the manifest. Changeset: `noemata`
   minor.
2. **Validation of managed files.** `PackFileModified` and `PackFileMissing`
   in `frame_store_errors.ts`, the check in `validateAll`, a CLI test that
   validates an installed checkout with an edited and a deleted pack file, and
   store tests for scoped validation and an invalid manifest. The shipped-pack
   validation test publishes every manifest, so CLI and store hashes must
   match. Changeset: `noemata` minor.
3. **Stale override entries.** The stale rule in the three merges, recording
   in the overlay appliers, and the `stale_override_entry` warning. The merge
   tests gain stale cases; store tests show the other workflows and connectors
   still listed. Docs: `workspace/ownership-and-git.md` and
   `accelerators/database-resources.md`. Changeset: `noemata` patch.
4. **`enable` and `disable` commands.** Specs, `setEnabled`, `FrameWorkspace`
   on the three hosts, the head check, registration, and the command
   reference in `packages/docs/content/docs/reference/cli-commands.md`, the
   `noemata-overview` skill, and the docs pages that show an `enabled`
   override. Tests: `setEnabled` over a `MemoryLayer` for base, existing
   override, new override, unchanged state, unknown ref, load error, override
   of a user-authored file, stale hash; a CLI test
   through `resolveRegisteredCommand`; `createServerCommandHost` with a pinned
   revision at and behind the head; the browser registry and host hook.
   Changeset: `noemata` minor.
5. **In-file provenance.** The schema field on the six kinds, the install
   stamp, and the regenerated schema snapshot (no `schema_version` bump while
   no release serves it). Docs: the frame and page field tables in
   `reference/frame-schema.md` and `workspace/ownership-and-git.md`. Tests:
   the install stamp on frames and pages, and the replacement of a
   `provenance` the source pack carries. Changeset: `noemata` minor.

Step 5 is independent of steps 2 to 4 and can land in any order after step 1.
The `+/manage` pages (noematahq/noemata-internal#2261) wire the commands through
`@expr/command` (noematahq/noemata-internal#2275) once step 4 is on `main`.

## Open points

- The name `.pack.json` for the published copy. The store currently hides only
  machine-local dotfiles, so the name works, but a visible name would be easier
  to find in an editor.
- Whether `PackFileModified` should also run inside `noemata integration reinstall`
  before the install restores the file, so the user sees that an edit was
  discarded.
- Change propagation between instances for DB-backed drafts (decision 11).
- Pack files as deployment or binary content (decision 4), which also decides
  whether managed files can be marked read-only on disk.
