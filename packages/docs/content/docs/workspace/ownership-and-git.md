---
title: 'Ownership, overlays & version control'
description: 'What Noemata writes to your project directory, what git tracks, who owns installed packs, and how to customize them with overlays and local files.'
---

## What's in a project directory

`noemata init` creates:

- `noemata.json` — the project [configuration](../reference/project-config.md). Committed.
- `noemata.projects.json` — the [multi-project registry](projects.md), when there is more than one project. Committed; it's shared, repo-wide data.
- `noemata.lock.json` — the concrete versions of the managed service binaries this project installed (ClickHouse, the OpenTelemetry collector), recorded the first time each is provisioned. Commit it: it is what makes a teammate's `noemata compose up` install the same versions yours did, rather than whatever the configured constraint resolves to that day. Delete an entry to let the next `up` re-resolve it.
- `@frames/` — frame definitions, including everything installed by [integrations](../integrations/index.md).
- `config/` — generated configuration for Noemata-owned services (ClickHouse, the collector, the app).
- `.env` — the project's secrets: the database credentials and the encryption key for session cookies. Written owner-readable (`0600`) and always gitignored. See [The `.env` file](../reference/project-config.md#the-env-file).
- `.data/` — local, machine-specific state: logs, PIDs, generated JSON schemas, and `tracked.json`, which records the [base](resolving-conflicts.md) of each path: the version the checkout last fetched or published. Always gitignored.

Binaries live outside the project, shared across every project on the machine: `~/.noemata/bin` for the collector, `~/.clickhouse/versions` for ClickHouse. Nothing there is project state — deleting it only means the next `up` downloads again.

## Pack ownership

An integration owns the files its frame pack installs under `@frames/`; you own every other file in the pack directory.

- **Pack files.** Each integration install, including [`noemata integration reinstall`](../reference/cli-commands.md#integration), updates pack files to match source and overwrites local edits and deletions when a recorded base is available. A pack without a recorded base is adopted as-is on the first install. The install writes `.pack.json` in each pack directory. The manifest records the integration, its title, its icon name or SVG file path, the package version, and the installed files with their SHA-256 hashes. The install also stamps each installed frame, page, template, workflow, resource, and connector file with `provenance: { "integration": { "id": "<id>" } }`; files without that field were written by a user. The navigation sidebar and the Files and Publish pages show the pack title and icon. Validation (`noemata validate`, the dev server, and publication) reports an error when a listed file is missing or has different contents.
- **Your files.** Each pack carries a generated `@frames/<pack dir>/.gitignore` that names exactly the files the pack installs. Anything else you add inside the pack directory, such as an overlay, a concrete route beside a parameterized one, or a sibling page, is tracked by git, with no `.gitignore` edit of your own. The install never rewrites or removes these files.
- **Changing pack files.** Use overlays or files of your own; see [Customizing without forking](#customizing-without-forking). The `workflow`, `resource`, and `connector` enable and disable commands write a pack entry's `enabled` field to the file's `.overrides.json` ([CLI reference](../reference/cli-commands.md#workflow)).

The CLI installs the core pack in every project. It places Noemata's views and templates in `@frames/@core/` and inherited routes in `@frames/+/`. The generated `.gitignore` lists only files shipped in the core pack; user-added routes remain tracked. The ID `core` is reserved.

The integration install tells a local change apart from an upstream one by comparing each file against what it last installed, recorded under `.data/packs/`.

## Customizing without forking

The integration install overwrites each file an [integration](../integrations/index.md) installed to match source, so an edit in place is lost on the next `noemata integration reinstall`. Customize installed content in two ways:

### Extend by reference

Add a **sibling** frame or page that references the installed one and layer your changes on top, rather than editing it in place:

- Add the installed frame to a view's `imports` to inherit its scalars and scope — see [Views](../frames/views.md).
- Pull a specific block or expression template in with `@block/use` or `@expr/use` — see [Templates & context](../pages/templates.md).

The [frame schema reference](../reference/frame-schema.md) has the full `imports` and reference surface.

### `.overrides` overlays

An overlay modifies the file with the matching base name. Put `index.frame.overrides.json` beside `index.frame.json`. Other supported overlays are `*.page.overrides.json`, `*.templates.overrides.json`, `*.workflows.overrides.json`, `*.resources.overrides.json`, and `*.connectors.overrides.json`.

```json no-validate
{
  "$schema": "../../../.data/schemas/frame.overrides.json",
  "view": {
    "tables": { "logs": { "table": { "from": "otel_logs", "with": { "Sev": "SeverityText" } } } }
  }
}
```

Overlay fields are optional. An overlay can add or replace fields; it cannot delete base fields. Frame overlays can modify views and replace `scope.where` or `scope.inherit`. The base frame's `scope.params` remain unchanged. See the [frame schema](../reference/frame-schema.md). Page overlays replace page content. Template overlays replace named templates. A `#/` template reference in an overlay names a template of the base file. `noemata compose up`, `init`, and `config` add `$schema` to supported overlays that lack one, so editors validate them and provide completion. Publishing adds the key to changed overlays that lack it. Editing an overlay reloads the frame. An overlay without a matching base file fails validation.

Commit `.overrides` files with their base. Publication includes both files, including overlays inside pack directories. The integration install updates pack files and preserves `.overrides` files.

A `*.resources.json` takes an `.overrides` overlay too; see [Database resources](../accelerators/database-resources.md#ownership-and-local-files).

Workflow overlays merge entries by workflow name. Each supplied field replaces the matching base field. `execute` replaces as a whole; a new name adds a workflow. For example, this overlay enables one workflow:

```json no-validate
{ "workflows": { "service_error_rate": { "enabled": true } } }
```

`noemata workflow enable <path>#<name>` and `noemata workflow disable` write this entry to the overlay when an installed pack manages the base file ([CLI reference](../reference/cli-commands.md#workflow)).

An overlay entry that sets only `enabled` for a workflow name the base does not define has no effect. This can happen when a pack upgrade removes or renames a workflow. Validation reports a `stale_override_entry` warning, and the other workflows remain available. Resource and connector overlays follow the same rule.

Choose the overlay for the file that owns the change. A page overlay replaces `page` as a whole. A template overlay replaces one named template. A frame overlay can change a view scalar used by every frame that imports that view.

### Local files

A file is local when it is inside a directory named `.local` or ending in `.local`, at any depth. Git ignores these directories, and publication excludes their files. File names do not determine locality: a filename such as `mine.local.frame.json` remains shared. Each local frame or page has its own route. Local files do not merge into shared files.

- A local file may reference shared and local files.
- A shared file cannot reference a file in a local directory. Validation checks view imports, `use` references, table-factory files, embedded frames, and link targets.
- Rendering rejects embedded local routes and local table files under a shared root. This check also covers routes and file paths computed by expressions.
- An `.overrides` file beside a local base is local too.
- To try a shared frame or page change without publishing it, copy the file into a local directory and open its route.
- A workflow file in `svc/.local/` uses the view of the `svc` frame.

## Shared state directory

The `.shared` directory holds Noemata-managed state, including workflow state and deployment revisions. Git ignores and publication excludes these files. Noemata rejects writes to `.shared` paths it does not own.

Frame discovery excludes directories named `.shared`, including their frame, page, template, workflow, and Markdown files. Keep navigable content outside those directories; direct file-store access remains available for deployment state.
