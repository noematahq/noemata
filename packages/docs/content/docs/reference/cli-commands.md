---
title: 'CLI commands'
description: 'Every user-facing `noemata` command and its flags, grouped by what it does.'
---

This page lists the user-facing `noemata` commands and flags. Commands use the form `noemata <command> [options]`. Run `noemata <command> --help` for the current flag list.

## Global usage

```sh
noemata <command> [options]
```

- Running `noemata` without a command runs `noemata compose up`.
- `noemata --help` (or `-h`) — list the available commands.
- `noemata --version` (or `-v`) — print the installed version (as the first argument only).
- `--project <path>` (or `-p`) — every command except `ls` and `tray` takes this to target a specific project directory. It defaults to the nearest project (the closest `noemata.json` in the current directory's ancestry).
- **Only `compose up`, `init` and `config` create a project.** Every other command acts on one that already exists: with none in scope they report that and exit `1`, rather than offering to make one. In a repo with several registered projects and no `--project`, the interactive commands still offer to pick among them — choosing is a read; creating is not.
- **Setup writes nothing until it finishes.** Press Ctrl-C at the location prompt or any wizard question to cancel. Cancellation leaves the filesystem unchanged: no `noemata.json`, project directory, or entry in `noemata.projects.json` is created. The wizard creates the project after the last question. It shows a summary and does not ask for a separate final confirmation.
- **Cancelling a prompt exits `130` (`128 + SIGINT`).** Shells use this code for interrupted commands. A cancelled command therefore stops a chain such as `noemata compose up && …`. Answering _no_ to a confirmation exits `0`; declining `noemata rm` is a completed choice. Backing out of an offer after the work is complete also exits `0`, such as declining the restart prompt at the end of `noemata config`.
- `--debug`, `--trace`, `--silent` — every command takes these to raise or silence log output.

## Upgrading a workspace

### `upgrade`

```sh
noemata upgrade [--project <path>] [--dry-run] [--verbose] [--confirm-workflows-stopped] [--adopt-tables] [--yes]
```

Upgrade an initialized workspace and its configured deployment to the current CLI build. The command runs as the current user, using the configured database credentials. It can raise the required build for every connected instance. Deploy compatible server builds before resuming service.

- `--confirm-workflows-stopped` confirms all workflow runs have finished and every connected runner will remain stopped until the upgrade completes and compatible builds are deployed. Migrations that change workflow hashes require this acknowledgement in a dry run too. Without it, the command prints the plan and exits `1` before asking for approval. The plan lists the detectors that are still building their baseline. Application discards their saved progress, and each detector builds its baseline again.
- `--verbose` shows complete publication and workspace diffs and detailed resource steps. Routine diagnostic logs are suppressed by default. `--debug` includes this review and diagnostic logs.
- `--dry-run` stages migrations and validates the workspace and proposed revision. It shows status indicators, file and resource counts, validation results, and migration warnings without applying them. Identical publication and workspace changes share one summary. Storage permissions are checked when the real upgrade applies DDL.
- `--adopt-tables` approves the adoption of every existing table without an owner comment that a `managed: true` [`table` entry](../accelerators/database-resources.md#publishing-tables) declares, such as the `otel_*` tables an exporter created before the refreshed packs declared them. Without the flag, the command asks after it prints the plan in a terminal, in a dry run too, and refuses the adoption with `--yes` or outside a terminal.
- After validation, review the plan and approve it in the terminal. `--yes` approves without prompting and is required to apply outside a terminal. Declining exits without changes. If files, configuration, checkout bases or the served revision change after planning, rerun to review a fresh plan.
- The command refreshes selected integration frame packs already present in each location, runs bundled migration scripts, validates files, applies Noemata storage schema updates and enabled database resources, and publishes the full reviewed workspace. After it accepts the workspace and the deployment, and before validation, it writes this build's workspace JSON schemas to `.data/schemas/`, including in a dry run, so editors can validate repairs against the same schemas. Service config files are regenerated after a successful upgrade. The command does not provision infrastructure, download binaries, restart services, or apply integration edits to external applications.
- Existing unpublished edits and repairs are included in publication. Files marked local and project configuration remain local. Remote-only files are retained; tracked deletions are published. Resolve conflicts with the served revision before upgrading. If a script cannot determine a safe conversion, repair the named files in this workspace and rerun.
- Completion is recorded in the revision's `migrations` list and independently in `.data/upgrade.json`. Run the command in each workspace. A failure can leave deployment storage or a published revision upgraded; rerun the command to finish the local work. A workflow-retirement failure names the state that needs repair before retrying.
- Pack files with local edits are preserved. Keep installed pack manifests until the upgrade completes. Linked packages must point at versions compatible with the target build; upgrade does not change package links or install npm updates.
- Browser drafts are separate from the disk workspace. Use the CLI for upgrades, reload the browser after deploying the matching build, and resolve draft conflicts before publishing from the browser. Refresh integration skills with `noemata integration reinstall`.

See [Upgrading workspaces](../workspace/upgrading.md) for troubleshooting and migration-specific conversions and limitations.

## Running the stack

### `compose up`

```sh
noemata compose up [--only <services> | --except <services>] [--detach] [--dev | --prod] [--edit] [--open | --no-open] [--shift-ports] [<configuration flags>]
```

`compose up` regenerates service configs and starts managed services: ClickHouse, the OpenTelemetry collector, and the Noemata UI. It skips external services. If the project is not configured, `compose up` runs the setup wizard first (see [Configuration flags](#configuration-flags)). For a configured project, it exits with an error when neither the environment nor `.env` sets the server encryption key, such as in a fresh clone; run [`init`](#init) first. It doesn't install integrations; run [`integration reinstall`](#integration) to install them, and [`validate`](#validate) to check whether they are current. After ClickHouse starts, `compose up` checks deployment readiness without writing. If initialization is needed, it lists the steps. `--yes` initializes without a prompt; initialization validates generation 0 with the checks used by [`init`](#init). Otherwise, `compose up` asks in a terminal and stops when no terminal is available. If the deployment remains unready, `compose up` reports the reason and does not start the server. The services start in the order ClickHouse, collector, server. When the deployment owns the collector's tables ([`collect.schema`](project-config.md#collect) is `noemata`, the default), the readiness check runs before the collector starts, and the collector does not start while the deployment is unready. When the collector owns them, the collector starts before the check.

- `--only <services>` — start only the listed services instead of all managed ones. Comma-separated; one or more of `db`, `collector`, `server` (e.g. `--only db,collector`). Other managed services are left untouched.
- `--except <services>` — the inverse: start every managed service _except_ the listed ones (e.g. `--except db` to skip ClickHouse). Same names as `--only`; mutually exclusive with it.
- `--detach` (`-d`) — spawn a detached supervisor per service instead of running attached to your terminal. The command waits up to 60 seconds for ClickHouse and the server to report ready. If either misses the deadline, the command exits 1 and its supervisor keeps running. Stop the supervisor with [`compose stop`](#compose-stop).
- `--dev` / `--prod` — force development mode (serve the UI from source with hot-reload) or production mode (the prebuilt server bundle). Mutually exclusive; auto-detected when neither is given. Development mode needs the Noemata monorepo source, so an installed CLI always runs production and rejects `--dev`.
- `--edit` — for this run, use the project directory as the draft of the project's `fs: remote` deployment, and turn off workflow scheduling. The server serves the files on disk layered over the published revision, so a checkout of a production config can preview edits without running production workflows. `--edit` sets `fs.remote.disk` and turns off `workflows.enabled` for the server of this run, and does not change `noemata.json`. It fails for a project that is not `fs: remote`.
- `--open` / `--no-open` — open the UI in your browser once it's ready. On by default in a terminal, off otherwise (agents/CI).
- `--shift-ports` — when another process holds a required port and no managed service is already running, shift the shiftable managed ports to the next free `+100` band without asking. Pinned ports stay unchanged and must be free for services the run will start. See **Port conflicts**.
- `--config` (`-c`) — re-run the configuration wizard before starting.

**Port conflicts.** Before starting, `compose up` checks every port its managed services need. If another process holds a required port, `compose up` reports the service and process. When no managed service is already running, the command can shift the shiftable managed ports to the next free `+100` band and write them to `noemata.json`. Pinned ports stay unchanged and must be free for services the run will start. The command asks before shifting in a terminal; `--shift-ports` applies the shift without asking. Without a terminal or `--shift-ports`, `compose up` reports the available band and stops. The setup wizard that `compose up` runs for an unconfigured project or with `--config` checks the ports the same way and also honors `--shift-ports`. After a shift, `compose up` reapplies integration file edits such as the OTLP endpoint in `~/.claude/settings.json`, so they use the shifted collector ports. If a service is already running, stop it with [`compose stop`](#compose-stop) before shifting ports. Use [`compose stop`](#compose-stop) or [`compose kill`](#compose-kill) to stop a stale Noemata process that holds a port.

### `server`

```sh
noemata server [--project <path>] [--debug | --trace]
```

Run the Noemata server in **this** process, attached, with no supervisor — one Node process where [`compose up`](#compose-up) needs two. For deployments that already supervise their processes: a container runtime, systemd, or a terminal you keep open.

It starts only the server. ClickHouse and the OpenTelemetry collector are `compose up`'s job, so `server` suits a deployment pointed at a ClickHouse you already operate.

- **Requires the encryption key.** `server` exits with an error when neither the environment nor the project's `.env` sets `NOEMATA_ENCRYPTION_SERVER_KEY`. Run [`init`](#init) once to write it.
- **Writes no service configs.** `server` builds the managed server config from `noemata.json` in memory, in place of `config/server/server.yml`, and loads `config/server/server.overrides.yml` after it. It doesn't write the JSON Schemas, `.gitignore`, or other service configs, and it doesn't check the installed integration content. It creates `.data/instance.json` when the project has none, and its PID files under `.data/run/`.
- **No [configuration flags](#configuration-flags).** `server` doesn't configure a project or install integrations. Run [`init`](#init) and [`integration reinstall`](#integration) first.
- **Checks the deployment's settings.** The server starts and logs a warning when the head revision's `db` settings differ from the server config or the revision has no settings file. The warning names each differing field and identifies which settings each reader uses. Scheduled workflows read the revision's settings. Pages and API requests read the revision's settings, or the project's `.settings.json` when drafts are on disk (`fs.local`, or `fs.remote` with `disk: true`). Run [`publish`](#publish) with the server's config to record its settings. The warning does not compare integration settings.
- **Always production.** `server` runs the prebuilt server bundle; there is no development mode. Use `compose up --dev` for hot-reload from source.
- **No respawn.** With no supervisor a crash exits the process rather than being restarted in place — which is what you want when something outside is watching. Set your orchestrator's restart policy accordingly (`docker run --restart`, systemd `Restart=`). A shutdown signal exits `128 + signum` (143 for SIGTERM), so an operator-initiated stop is never reported as a crash.
- **Visible to the lifecycle commands.** `server` records the same PID files as attached `compose up`. [`compose status`](#compose-status) reports it, and [`compose stop`](#compose-stop) stops it. The server removes its PID files when it exits and refuses to start if another live process holds them. [`compose kill`](#compose-kill) leaves it running; stop the process that supervises it.

### `compose stop`

```sh
noemata compose stop [--project <path>]
```

Stops every running service for the project, including supervisors started under a previous config. Stops the project's running agent turns and removes queued prompts. Agent turns continue after the server stops unless `compose stop` stops them. Use `compose kill` to find stray processes across worktrees.

### `compose status`

```sh
noemata compose status [--project <path> | --all] [--json]
```

Shows whether each managed service is running, from its PID files. Services configured as `external` are listed as not managed by Noemata. The output also includes the UI URL while the server runs, and the log directory.

- `--all` (`-a`) — show every project in [`~/.noemata/registry.json`](../workspace/projects.md#the-user-registry), and the entries that do not resolve to a project.
- `--json` — print `{ "projects": [...], "stale": [...] }` on stdout. Each project has `name`, `dir`, `server_url` (`null` while the server is not running), `run_dir` (the PID files), `log_dir`, and `services`.
  - Each entry in `services` has `service` (`clickhouse`, `collector`, or `noemata`) and `state`. `running` and `stale` (the recorded worker process is not alive) include `worker` and `supervisor` (`null` when no supervisor is alive), each with `pid` and `started_at`. `starting` (a supervisor is alive, without a worker) includes `supervisor`. `stopped` and `unmanaged` include neither.
  - Each entry in `stale` has `file` and `problem`. Without `--all`, `stale` is empty.

### `compose kill`

```sh
noemata compose kill [--all] [--project <path>]
```

Find and stop stray Noemata processes across every project and worktree by scanning the process table — no PID files needed, so it catches daemons left behind by a deleted worktree or a backgrounded `compose up`.

- `--all` — also stop top-level `noemata compose up` sessions in addition to detached supervisors. [`noemata server`](#server) is never stopped: it belongs to whatever is supervising it — stop that, or use [`compose stop`](#compose-stop).
- `--project <path>` — only stop processes belonging to this project (defaults to every project).

`compose kill` also stops agent turns for each affected project and for the directory passed to `--project`.

### `demo`

```sh
noemata demo [start] [--profile <full|standard|slim>] [--clickhouse-url <url>] [--project <path>] [--agents | --no-agents] [--tls <mkcert|self-signed|none>] [--detach] [--dev | --prod] [--open | --no-open] [--shift-ports] [--yes] [--verbose]
noemata demo stop [--project <path>]
noemata demo status [--project <path>]
noemata demo rm [--project <path>] [--force]
```

Runs the Noemata demo in a Kubernetes cluster inside Docker Desktop; see [Run the demo](../getting-started/demo.md). `noemata demo` runs `start` when no command is given, including when the arguments contain only options. `start` downloads `k3d` and `kubectl` into `~/.noemata/bin` when needed. It creates or updates the project, creates or resumes its cluster, and applies the platform. The cluster's collectors do not create the telemetry tables; the first publication of the project's deployment does. With an in-cluster ClickHouse, `start` waits for ClickHouse and then prepares the deployment as `compose up --yes` does. With a remote ClickHouse, it prepares the deployment before applying the platform. `start` checks that the telemetry tables exist, applies the selected shop profile, and runs [`compose up`](#compose-up) without waiting for shop pods. Each new project gets a generated `deployment.name` with the prefix `noemata_demo_` and 8 random hexadecimal characters. The deployment name determines the cluster name, such as `noemata-demo-0a1b2c3d`. The project's ClickHouse connection records the cluster ports for an in-cluster server; `.data/demo/config.json` records the profile and shop port. `stop` stops the project's services and pauses its cluster, preserving the data. `status` reports the cluster state, ready pods and image pulls or container errors in the platform and shop namespaces, and running project services. `rm` stops the services, deletes the cluster and its data, drops the demo's database on a remote ClickHouse, then removes Noemata-owned files, including deployment revisions and the resource ledger in `.shared/`. The command prompts for confirmation; use `--force` to skip it. Without `--force`, run `rm` in a terminal.

- `--profile` — shop components to run: `full`, `standard` (default), or `slim`. The profile is fixed while the cluster exists; run `rm` before choosing another.
- `--clickhouse-url <url>` — HTTP(S) URL of a remote ClickHouse server for a new demo. The cluster runs the collectors and shop, and the server stores telemetry in the demo's own database. In a terminal, `start` asks for the ClickHouse account and an optional ClickHouse Cloud API key for server metrics. Without a terminal, it reads `NOEMATA_USERNAME`, `NOEMATA_PASSWORD`, `CLICKHOUSE_PROMETHEUS_USERNAME`, and `CLICKHOUSE_PROMETHEUS_PASSWORD`. See [Remote ClickHouse](../getting-started/demo.md#remote-clickhouse).
- `--project <path>` — the demo project directory. Without it, every `demo` command uses the demo project that contains the current directory. `start` outside a demo project asks for a directory; `--yes` accepts the default `./noemata-demo`.
- `--yes` (`-y`) — deploy without asking. In a terminal, `start` otherwise lists the profile, services, ports, and estimated Docker memory, then asks before creating a new cluster.
- `--agents` / `--no-agents` — whether a new project installs detected coding agent integrations (Claude Code, Codex). `--agents` allows their external file writes. Without either flag, an interactive first start offers detected agents, then the setup wizard asks before external writes if any are selected; `--yes` installs none.
- `--tls <mkcert|self-signed|none>` — TLS backend for the UI. A new project uses `mkcert` when installed and `self-signed` otherwise; omitting the flag preserves an existing project's setting. `none` serves plain HTTP.
- `--verbose` (or `--debug`, `--trace`) — print the output of k3d and kubectl. `--debug` and `--trace` also raise the log level. Without any of these flags, `start` writes that output to `.data/demo/start.log` and prints the last lines of the log when a step fails.
- `--detach`, `--dev` / `--prod`, `--open` / `--no-open`, `--shift-ports` — as for `compose up`.

Before creating or resuming a cluster, `start` checks that Docker is running and has enough free memory for the selected profile. Before creating a cluster, it reuses the project's recorded ports when they are free. Otherwise, it tries uniform offsets from 0 through 99 for ports 18123, 19000, and 18080, skipping ports published by other k3d clusters, including stopped clusters. The project records the selected ports.

## Project lifecycle

### `init`

```sh
noemata init [--project <path>] [--adopt-tables] [<configuration flags>]
```

Set up the instance at `--project` or in the current directory. For a new deployment, `init` creates generation 0 and can retry its installation until generation 0 is served. For an existing deployment, it attaches the instance to the served revision without creating a revision or retrying resource installation. Use `publish` for changes and installation retries after a revision is served. The command does not search parent directories; running it in a project subdirectory creates a nested project.

- **The project.** Without a project at the target, `init` runs the setup wizard and creates one (interactively it first asks where, pre-filled with the target). With one there, it keeps every setting and asks only about the settings that are unset; `--yes` fills those with the defaults, and a run without a terminal and without `--yes` asks nothing and leaves them unset. It then writes the managed service configs and the project's `.env` secrets, and installs the enabled integrations, none of which a fresh clone has. The agent panel's coding agents are configured per machine in [`noemata.local.json`](./project-config.md#noematalocaljson). When neither config file sets `agents`, `init` asks which detected agents to enable and writes the answer to that file.
- **Encryption keys.** When `.env` has no `NOEMATA_ENCRYPTION_SERVER_KEY` and the project's `fs.remote` deployment already serves a revision, `init` (and `config`) ask for the deployment's server key, which lets this instance share sessions with the deployment's other instances, and for its `NOEMATA_ENCRYPTION_CREDENTIAL_KEY`, which reads the deployment's shared credentials. An empty answer generates a new server key and leaves the credential key unset. Without a terminal, they generate the server key and warn. For a new deployment, or when ClickHouse can't be reached yet, they generate the server key without asking.
- **A new deployment.** `init` creates the coordination table when the server config uses ClickHouse Keeper. It creates the sessions table when the server stores sessions in ClickHouse (`api.session.storage: db`). It applies the file-store schema. Before publishing revision 0, the first revision served by the server, `init` validates its files with the checks used by `publish`. Revision 0 contains the publishable files on disk, including installed packs, for `fs.local` or an empty remote store. If a remote store already has working files from before revisions existed, revision 0 preserves those files instead. Initialization installs the revision's managed tables before serving it, so a new deployment needs no separate `publish` before collector startup. Local files are excluded from revision 0; validation reports references to those files. If validation finds errors, `init` prints them, publishes nothing, and exits `1`. Fix the files and run `init` again; `init` has no `--force`. Revision 0 adopts each existing table without an owner comment that a `managed: true` [`table` entry](../accelerators/database-resources.md#publishing-tables) declares only after approval. `--adopt-tables` approves every adoption. Without the flag, `init` prints the plan and asks in a terminal. With `--yes` or without a terminal, `init` refuses the adoption, publishes nothing, and exits `1`. When a revision is already served, `init` keeps that revision and leaves deployment schema and resource work unchanged. Use `config` or `compose up --yes` for schema and session-storage preparation.
- **A disk draft.** With `fs.remote.disk: true`, `init` materializes the served revision to disk and records the fetched file versions, for a new deployment and for an attachment. Existing local edits are preserved; resolve conflicts with `fetch`. Plain `fs.remote` keeps drafts in the file store and does not materialize revision files to disk. If the checkout has no tracked revision, `init` records the served version as the [base](../workspace/resolving-conflicts.md) of each file already held at that version, such as `.settings.json`. This prevents the first `publish` from reporting those files as differing on first run.
- **A missing head.** When a remote deployment serves no revision but its store holds revisions, `init` publishes nothing, names the latest revision, and exits `1`. This includes generation 0 after interrupted setup or loss of ClickHouse Keeper data. Run `noemata publish --restore-head <id>` to repair the stored revision's resources and serve it without publishing checkout changes. Local deployments require recovery for generation 1 or later; a local generation 0 is rebuilt from disk.

The server does not initialize a deployment. It applies no schema and publishes no revision. It refuses to start when the deployment lacks its schema, coordination or sessions table, served revision, or a revision written by the current version. Use `init` to create a new deployment or attach an instance, `config` or `compose up --yes` to prepare schema and session storage, and `publish --restore-head <id>` to recover a lost head. Initializing a store requires the project's [ClickHouse accounts](#connecting-to-clickhouse). After managed ClickHouse starts, `compose up` checks the store and initializes it with `--yes` or after terminal confirmation. An `fs: remote` project also needs `coordination.clickhouse_keeper` in its server config. `init` exits `1` when an operator must resolve an initialization failure. It exits `0` when ClickHouse is not reachable yet, and when the managed ClickHouse is not running, in which case it doesn't connect and leaves initialization to `compose up`.

- **The menu bar app.** On macOS, `init` installs and starts the [Noemata menu bar app](#tray). [`--no-external-edits`](#configuration-flags) and `integrations.external_edits: false` skip installation; `init` prints a message with the install command.
- **The user registry.** `init` and `config` add the project to `~/.noemata/registry.json`, a per-user list of projects on this machine. They add the nearest `noemata.projects.json` that lists the project, or the project's `noemata.json` when no manifest lists it. [`--no-register`](#configuration-flags) and [`register: false`](./project-config.md#register) skip the write. See [The user registry](../workspace/projects.md#the-user-registry).

`init` also downloads the managed ClickHouse and OpenTelemetry collector binaries into shared caches at `~/.noemata/bin` and `~/.clickhouse/versions`. The first run downloads a few hundred megabytes. Account for this on metered connections and in CI.

### `config`

```sh
noemata config [--project <path>] [<configuration flags>]
```

Run the interactive setup wizard for an existing project. It prompts for the database, collector, integrations, external config edits, agent skills, the agent panel, and HTTPS. For an external ClickHouse with the `clickhouse` integration installed, `config` and `init` detect the oldest replica's release and record it as `integrations.installed.clickhouse.compatibility` in `major.minor` format. They query the connected server when `db.clickhouse.cluster` is `false` or ClickHouse rejects the cluster query. If they cannot read a version, they leave the setting unchanged. Interactive runs ask before replacing a different recorded value. With `--yes`, the commands record the release only when the setting is unset. The wizard then writes the project and managed service configs, prepares the deployment schema and session storage, and applies retention-policy changes to the store schema. It creates generation 0 for a new deployment and keeps an existing served revision.

### `integration`

```sh
noemata integration add <package>[@<version>] | <path> | <id>
noemata integration remove <package> | <id>
noemata integration list
noemata integration reinstall [<id>...] [--no-skills] [--no-external-edits] [--no-validate]
noemata integration watch [--no-skills] [--no-external-edits]
noemata integration check [<dir>]
```

Manage which [integrations](../integrations/index.md) a project has, including ones published as npm packages.

- `add` with a package name installs it into the project directory with the project's package manager (the one whose lockfile is present, or npm, creating `package.json` when there is none), records it under `integrations.packages` and, by the id its manifest declares, under `integrations.installed`, writes the service configs, and installs the integration content as `reinstall` does. Without `@<version>`, it selects the newest stable release whose Noemata compatibility and SDK peer ranges admit the running versions. If published releases declare compatibility ranges and none admits the running versions, the command exits with an error. It also exits with an error and leaves `noemata.json` unchanged when the package provides an id that another integration provides or when `@frames/<id>/` contains files that no integration installed. A package that [provides several integrations](../integrations/index.md#installing-integrations-from-npm), or one that does not load yet, is recorded under `packages` only, and the ids it provides are printed. A path installs a local checkout as a link, for developing an integration. An id of an integration the project can see, shipped or provided by an installed package, records it under `installed` without installing anything.
- `remove` with a package name uninstalls the package and drops its entry from `packages` and every id it provided from `installed`; with an id, it drops the entry under `installed`. Pack files stay under `@frames/` until an install runs with `remove_orphans` on.
- `list` prints every enabled integration: its id, whether it ships with the CLI or which npm package and version provides it, and whether it loaded. A package that was skipped shows why: a Noemata version outside its declared range, a missing requirement, or settings that fail its schema.
- `reinstall` installs the content of the named integrations, or of every enabled integration when it names none, from the integration packages the project loads: the frame packs under `@frames/`, the agent skills, and the integrations' edits to files such as `~/.claude/settings.json`. It exits with an error when an id names no enabled integration. It then validates the frames it wrote and the frames that reference them; `--no-validate` skips the validation. A named subset removes no orphaned packs. `--no-skills` and `--no-external-edits` work as described in [Configuration flags](#configuration-flags). Run it after upgrading Noemata or an integration package, and use [`test`](#test) to render the frames against the live backend.
- `watch` installs every enabled integration, then installs again whenever a frame pack or skill file changes in an integration's source: the integrations that ship with the CLI, and the `frames/` and `skills/` directories of every other enabled integration, such as a package linked with `add ../path`. It runs until Ctrl-C. A running server picks up the installed files.
- `check` validates the integration package in `<dir>` (default: the current directory) without a project: the manifest, the `compatibility` and SDK peer ranges against the running version, `requires` ids that neither Noemata nor the package provides, each entry module, each skill pack, each settings schema, and the frame packs, installed into a temporary workspace beside the shipped packs they `require` and validated as `noemata validate` would. Every problem is printed and the exit code is non-zero when there is one.

Whether a package may write outside the repository is a separate decision, recorded as `trusted` on its entry under `integrations.packages`; see [Trusting a package](../integrations/index.md#trusting-a-package).

### `ls`

```sh
noemata ls [--all]
```

List every project registered in the nearest `noemata.projects.json`, plus the project containing the current directory, with each one's configured state and any running services.

- `--all` (`-a`) — list every project in [`~/.noemata/registry.json`](../workspace/projects.md#the-user-registry) instead, including the projects of each registered `noemata.projects.json`. Entries that do not resolve to a project are listed as warnings.

### `rm`

```sh
noemata rm [--project <path>] [--force]
```

Unlink the project from `noemata.projects.json`, remove its `noemata.json` from `~/.noemata/registry.json`, and, when confirmed, delete the files Noemata owns in the project directory (config, state, `.env`, and on-disk workspace content). Refuses to run while services are alive unless `--force` is set.

- `--force` (`-f`) — stop running services and skip the confirm prompts, **taking their defaults, which are yes**: the project is unlinked _and_ its Noemata-owned files are deleted, with no further confirmation. That includes `@frames/`, `config/`, `.data/`, `.env`, `noemata.lock.json`, and every path listed in `.data/tracked.json`. Run it without `--force` if you want to be asked.

### `tray`

```sh
noemata tray install | noemata tray remove
```

Install or remove the Noemata menu bar app on macOS. The menu lists projects in [`~/.noemata/registry.json`](../workspace/projects.md#the-user-registry) and shows each managed service's state. Each project menu offers Start or Stop, Open Noemata, and Finder links to the project directory and logs. Starting a project stops other running projects first.

- `install` copies the app to `~/.noemata/Noemata.app`, writes the login agent `~/Library/LaunchAgents/sh.noemata.tray.plist`, and starts the app. The agent starts the app at every login, and restarts it if it crashes. Quitting from the menu stops it until the next login.
- The app expands registered project manifests, then runs `compose status --project <dir> --json` for each project in parallel. Commands run in your login shell (`$SHELL -ilc`), which loads startup files that configure `PATH` and Node.js version managers such as nvm.
- For each project, the app uses the nearest `node_modules/.bin/noemata` at or above its directory. In a Yarn Plug'n'Play project with `.pnp.cjs`, it runs `yarn noemata` from that directory. Otherwise, it uses `noemata` from the shell's `PATH`. Start and Stop use the same CLI as status reads. When no CLI is found, the submenu explains how to install one.
- `remove` stops the app and deletes the login agent and `~/.noemata/Noemata.app`.

[`init`](#init) runs `install` on macOS unless `--no-external-edits` or `integrations.external_edits: false` is set.

## Authoring

### `run`

```sh
noemata run <route|frame-id|path> [--sql <sql|->] [--expr <json|->] [--page <json|file|->] [--param <k=v>]... [--url <k=v>]... [--window <duration>] [--timeout <ms>] [--no-round-timerange] [--out <path>] [--json] [--project <path>]
```

Render **one** frame or page against the live backend and report its runtime errors and query performance — durations, rows and bytes scanned, server time, peak memory and cache outcome, grouped under the block that issued each query. Where `validate` sweeps the whole workspace for errors, `run` is the tool for working on a single dashboard. It opens its own connection — see [Connecting to ClickHouse](#connecting-to-clickhouse).

The target is a route or a workspace path (`@frames/services/checkout.frame.json`, or a path relative to your shell). A route may be a pattern (`services/{ServiceName}`) or a concrete instance (`services/checkout`), which binds the params its path names. `<folder>/index` resolves to the route `<folder>` when an index file (`<folder>/index.frame.json` or `<folder>/index.page.json`) serves it. Static validation runs first: a statically invalid frame is reported and **not** rendered, because rendering one produces downstream errors that hide the real cause. Each of the view's tables is then resolved against the backend, so a view whose columns don't resolve is reported even though the frame would still render over it.

A run fails on any of: a static error, a runtime error, a query the backend rejected, a view table that doesn't resolve, or a render that never settled. **Rejected queries count even when the frame rendered cleanly over them** — a block is free to catch a failed query and degrade, and that silent failure is exactly what this command exists to surface.

- `--sql <sql|->` — run **semantic SQL** against the view: its tables and columns by name (`FROM traces`, view scalars as columns), compiled through the view exactly as an authored query is, so the view's WHERE, scalars and the page's timerange all apply. The result renders as a table and the first page is printed.
- `--expr <json|->` — the same, for a table-valued `@expr/*` (`@expr/query`, `@expr/timeseries_query`, …) given as inline JSON.
- `--page <json|file|->` — render this page against the target's view instead of the page it declares, without writing anything to the workspace. It layers on top of the frame's overlays rather than replacing them, so the view you are rendering against is the one you would see in the app. A value starting with `{` is inline JSON, `-` reads stdin, anything else is a file path. Accepts either a block (`{"@block/stat": …}`) or a page definition (`{page, templates, routes}`). `routes.children` adds sections to the ones the target's page declares and replaces a section with the same key, and the target may name a section that only `--page` declares (`noemata run hub/cpu --page draft.json`). The frame's view, params, route and relative `@block/use` references are all unchanged — only the page differs, so a frame with no page beside it can be given one for the run.
- `--param <column=value>` — a route param, e.g. `ServiceName=checkout`. The command samples unset required params together from one row of live data in the render window that matches the params you set. Sampling skips values used by a concrete route beside the pattern, such as `checkout` for `services/{ServiceName}` when `services/checkout` exists. If no other matching value has rows, the command retries with those values included. A concrete route binds its own params, which take precedence over `--param`. Repeatable.
- `--url <key=value>` — URL state seeded before the render, for pinning state the page reads from the URL. Repeatable.
- `--window <duration>` — render at this window (e.g. `1h`, `15m`). Without it the route's own `settings.default_timerange` applies, which is the window a user would actually see. The report says which was used.
- `--timeout <ms>` — how long to wait for the render to settle. Defaults to `30000`.
- `--no-round-timerange` — query the exact window. By default each query's window expands to the bucket grid for its range length, as in the app (see [`_time_start` and `_time_end`](../frames/views.md)).
- `--out <path>` — where to write the JSON report, resolved against your working directory. Defaults to `<project>/.data/runs/<route>-<timestamp>.json`. The path is reported relative to your working directory when the file is under it, and absolute otherwise, so it can be opened as printed.
- `--json` — write the JSON report to stdout as well, and suppress everything else.
- `--no-overrides` — skip [`.overrides` overlays](../workspace/ownership-and-git.md#overrides-overlays). Runs apply these overlays by default. Values passed with `--page`, `--sql`, or `--expr` take precedence over file overlays, including when you pass `--no-overrides`.

`--sql`, `--expr` and `--page` are mutually exclusive — each replaces the page.

**ClickHouse's query caches are disabled for every `noemata run`** (`use_query_condition_cache`, which defaults to on, and `use_query_cache`), because the command exists to measure. Without that, a second run of the same command reads a fraction of the rows and looks faster — which is exactly the "did my change help?" comparison you would be making. Cold numbers are also the representative ones: the timerange compiles to millisecond-precision literals, so a real page view is never a cache hit either. `noemata test` is unaffected — it reports errors rather than timings.

```sh
noemata run @opentelemetry/views/traces --sql 'SELECT ServiceName, count() AS n FROM traces GROUP BY ServiceName ORDER BY n DESC'
```

Every run writes a JSON report (errors, per-query stats, the result preview, and the full telemetry tree) and prints its path. The per-query figures come from telemetry, so a project whose server has telemetry disabled gets a warning saying those checks did not run, rather than an all-zero report. Every run also mints a **run id** that is stamped on every span and log record it emits as `noemata.run.id`, so once the telemetry is ingested the whole run can be retrieved from the backend:

```sql
SELECT * FROM otel_traces WHERE SpanAttributes['noemata.run.id'] = '<run id>'
```

Blocks appear in the report under their declared `id` when they have one, and under their positional path otherwise — so naming the blocks you care about makes the report readable. Queries served by the in-process fast path are counted in the summary but left out of the tree, where they would bury the ones that actually cost something; the JSON report keeps every query.

Exits `0` when the frame settles with no runtime errors, `1` otherwise (static failure, runtime errors, a render that never settled, or an unreachable backend).

### `screenshot`

```sh
noemata screenshot <route|frame-id|path> [--page <json|file|->] [--param <k=v>]... [--url <k=v>]... [--window <duration>] [--width <px>] [--height <px>] [--scale <n>] [--timeout <ms>] [--out <path>] [--browser <path>] [--keep-browser] [--project <path>] [--dev | --prod]
```

Render **one** frame in a real browser and write it to a PNG — for a pull request, an issue, or handing an agent a picture of what it just authored. The target is spelled the same way as for [`run`](#run): a route — pattern or concrete instance — or a workspace path.

`run` cannot produce this: layout is an input to a frame's own rendering — a plot suspends until it has a measured size — so a headless render has no chart in it.

Static validation gates the capture exactly as it does for [`run`](#run): a schema-invalid frame still renders, as a page of downstream failures that hide the cause, so a picture of it is a picture of noise. It costs nothing — no database connection and no browser — and runs before either is started. **Runtime errors are captured rather than gated**: a panel whose query failed is often the thing you are trying to show someone.

Every PNG carries a 36px Noemata banner below the frame — the mark, the wordmark and `noemata.sh` — so an image that travels into a pull request or a chat says where it came from.

The command reuses the project's running server when one answers. Otherwise, it starts a short-lived server. In a monorepo checkout, that server renders the UI from source; an installed CLI uses the prebuilt app bundle. Pass `--dev` or `--prod` to select a mode. `--dev` requires a monorepo checkout. Before starting a server, `noemata screenshot` checks deployment readiness. If the deployment is not ready, it lists the preparation steps and exits. Run `noemata compose up --yes` to prepare the deployment. The command renders the chrome-less `/render/@frames/…` route, which omits the nav bar, top bar, and side panel. It captures the frame after the render stream settles and page elements finish loading their component code. For Markdown cells, the capture waits for the reader and each deferred cell's first visibility check, so visible cells include their output.

- `--page <json|file|->` — render the supplied page against the target's view. It accepts the same values as [`run --page`](#run): a bare block (`{"@block/stat": …}`) or a page definition (`{page, templates, routes}`). The override applies after the target's overlays. The target may name a section declared only by `--page` (`noemata screenshot hub/cpu --page draft.json`). A value starting with `{` is inline JSON; `-` reads stdin; any other value is a file path. The CLI sends the page to Chrome over CDP, not in the render URL, so large inline pages and files avoid URL and header size limits. `--sql` and `--expr` are not supported.
- `--param <column=value>` — a route param, e.g. `ServiceName=checkout`. Substituted into the route's dynamic segments; anything the pattern doesn't consume becomes a query param. Repeatable. **Every dynamic segment must be supplied.** Unlike [`run`](#run), this command does not sample a missing value from the database, so it refuses the route up front. It has to: the app resolves an unbound `{ServiceName}` as a literal rather than rejecting it, which would render a frame bound to an entity that does not exist — chrome and panels intact, every one of them empty — and a screenshot that looks right and means nothing is worse than none.
- `--url <key=value>` — URL state seeded before the render, for pinning state the page reads from the URL (`--url tab=latency`). Repeatable.
- `--window <duration>` — render at this window (e.g. `1h`, `15m`). Without it the route's own `settings.default_timerange` applies.
- `--width <px>` / `--height <px>` — the viewport to emulate. Defaults to `1600`×`1000`. Captures are viewport-sized rather than full-page: a `height: fill` panel has no footprint without a viewport. `--height` is the height the frame lays out against; the Noemata banner adds 36px below it.
- `--scale <n>` — device pixel ratio, so the PNG stays legible when zoomed. Defaults to `2`.
- `--timeout <ms>` — how long navigation and settling may take together. Defaults to `60000`.
- `--out <path>` — where to write the PNG, resolved against your working directory. Defaults to `<project>/.data/screenshots/<route>-<timestamp>.png`, reported relative to your working directory when the file is under it and absolute otherwise, so it can be opened as printed.
- `--browser <path>` — the Chrome/Chromium executable to drive. `NOEMATA_CHROME` sets the same thing.
- `--keep-browser` — leave the project-scoped headless browser open after a successful capture. A later screenshot reuses it. When the render URL and dev/prod mode match, a new `--page` value replaces the page in the current document and starts a new settle cycle without navigation. Pass the flag on each intermediate capture. Omit it on the last capture to close the browser. If Chrome closes first, the next command discards the stale browser state.
- `--dev` / `--prod` — render from monorepo source or the prebuilt app bundle. When neither is given, source availability selects the mode as it does for [`compose up`](#compose-up).

Screenshot always applies `.overrides` overlays, matching the browser's frame store. There is no `--no-overrides` flag for screenshot.

```sh
noemata screenshot services/checkout --param ServiceName=checkout --window 24h
noemata screenshot services/checkout --page first.page.json --keep-browser
noemata screenshot services/checkout --page second.page.json
```

#### The browser it drives

The CLI ships no browser. It drives the first installed Chrome, Chromium or Edge. With none installed, an interactive run offers a one-time Chrome for Testing download into `~/.noemata/browsers`; a non-interactive run (CI, a hook, an agent) fails instead of downloading ~150 MB unasked. `--browser <path>` or `NOEMATA_CHROME` skips the search.

Every capture mints a **run id** and prints it. The page stamps it on every span and log record it emits as `noemata.run.id`, and its resource carries `noemata.headless = 'true'`, so screenshot traffic can be retrieved, or excluded from real users' page loads. The page exports its buffered telemetry before the browser closes.

Certificate errors are ignored for the capture, so a local server's mkcert or self-signed certificate works. The setting applies only to the headless browser managed for screenshots. The browser normally closes after the PNG is written; `--keep-browser` retains it under the current project's `.data/` state for reuse.

On a server that requires a login, the capture uses the current user's [ClickHouse credentials](#connecting-to-clickhouse). It signs in when the server has `sign_in`. When the server has only `basic`, the headless browser sends the credentials in a Basic `Authorization` header, on requests to the server's own origin and nowhere else.

### `validate`

```sh
noemata validate [--changed] [--files <path|glob>]... [--progress <spinner|lines>] [--more-progress] [--no-overrides] [--hook] [--project <path>]
```

Check schemas and references for every frame, page, template, workflow, connector, and resources file without connecting to the backend. Errors exit non-zero; warnings are advisory.

Without `--changed`, `--files`, or `--hook`, `validate` also checks installed integration content against what [`integration reinstall`](#integration) would write. It warns about a missing or outdated frame pack, an unapplied integration edit to a file such as `~/.claude/settings.json`, and a missing `.settings.json` or one that differs from the settings projected from `noemata.json`. It fails when a frame pack was installed by a build whose schema version this build no longer serves, even if the pack version matches. Frame-pack checks run only when the server serves `@frames/` from disk: under `fs.local`, or `fs.remote` with `disk: true` in the effective server config. `server.overrides.yml` and `compose up --edit` can set that option.

Issues are grouped by file. Each issue starts with `path:line:column`, relative to the current directory, so terminals can open the file at that position. An issue authored in an [overlay file](../workspace/ownership-and-git.md#customizing-without-forking) names the overlay. Missing template files, imported frames, and files named by literal paths in `@expr/from_arrow`, `@expr/from_csv`, `@expr/from_json`, or `@block/md` are reported at the reference in the file that contains it. A resources file issue is reported at the entry field that holds it. The integration install's validation, the `--hook` output, and the static checks of `run` and `screenshot` use the same format.

- `--changed` uses added, edited, and deleted draft files to select affected files and their transitive dependents. Contents are compared with the draft's recorded base hashes. Untracked files count as additions, including before the first publication. A workflows file is selected when a template, connectors, or secret file its workflows read changes, including a template file that a guide loads. No changed files means no checks run.
- `--files <path|glob>` supplies explicit dependency-graph inputs. Repeat the flag to include multiple paths or globs. Combine with `--changed` to include both sets of inputs. Globs match workspace paths (`@frames/…`), with `{` and `}` matched literally.
- `--no-overrides` skips `.overrides` overlays.
- `--progress` and `--more-progress` control progress output as described under [`test`](#test).
- `--hook` reads edited paths from a coding-agent hook payload on stdin and uses the project's configured edit-hook mode, which may include live checks. See [Per-edit validation hook](#per-edit-validation-hook).

Use `noemata validate --changed` while editing and `noemata test --changed` to check affected queries and renders against live data. The `--offline` flag is removed; `validate` performs static checks and `test` performs static and live checks.

### `test`

```sh
noemata test [--changed] [--files <path|glob>]... [--route <route>]... [--case <json>]... [--window <duration>] [--concurrency <n>] [--progress <spinner|lines>] [--more-progress] [--no-round-timerange] [--no-triggers] [--no-overrides] [--project <path>]
```

Validate every frame statically, resolve its view tables against the live schema, and render it against the live backend. A table or scalar the database cannot resolve is reported even when no panel queries it. After a page settles, the render opens the drawer embedded by each table `row_trigger`, waffle `cell_trigger`, timeline `event_trigger` or caption trigger, graph vertex `click`, button `click`, or checkbox `change`. Each drawer opens for the block's first datum, one at a time, through three levels of nesting. The report associates errors raised while a drawer is open with the trigger that opened it. A trigger stays closed when its block has no datum, such as a table with no rows. A form `submit` drawer stays closed because a headless render has no user-entered values. See [Connecting to ClickHouse](#connecting-to-clickhouse) for credentials and database selection.

Before rendering, `test` compares each enabled [`table` entry](../accelerators/database-resources.md#table) of the checkout with the database, as `noemata publish` does, and changes nothing in the database. A difference that publication refuses stops `test` with the message of publication and exit code 1. `test` prints each notice of the comparison as a warning. Queries read a table that the next publication creates as a table without rows, and a column that the next publication adds as the column's `default` or the default value of its type. `test` prints one warning for each table read this way. See [Testing before publication](../accelerators/database-resources.md#testing-before-publication).

Online validation also checks referenced workflow credential availability on this host: managed revision status and environment-secret capability and value presence. It does not decrypt managed values or contact providers.

After previewing workflows, `test` renders each selected workflow's guide through the core `guide_view` template. The workflow-page render uses `+/detections/workflows/<name>` and sets `instance_key` to `null`. The instance-page render uses the latest detection record's `+/detections/workflows/<name>/instances/<key>` route and passes the record's instance key and described frame. Guide `block` cells that require an instance can run on the instance page. The lookup checks the capped test window first, then the route's full window. The instance-page render is skipped when neither window contains a detection record. Both renders are skipped when no frame is at or above the workflow file or the route of that frame has an unbound parameter. `--files` and `--changed` select workflows by defining file; `--route` and `--case` do not narrow this phase.

- `--changed` — use added, edited, and deleted draft files as the inputs to dependency-graph selection. Compare contents with the draft’s recorded base hashes; untracked files count as additions. No changed files means no checks run. Combine with `--files` to include additional inputs.
- `--files <path|glob>` — validate only the frames a change to these files **invalidates** in the dependency graph: the files themselves plus every frame that transitively references them (editing a shared view frame or a templates file revalidates every frame that uses it, along the route chain too). Each value is a concrete file path or a glob matched against workspace paths (`@frames/…`) — `{` and `}` match literally, so a glob can span a parameterized frame path (`'@frames/**/{ServiceName}/**'`). Repeatable. Without `--files` or `--changed`, the whole workspace is tested.
- `--route <route>` — render only these routes, each under its default state. A route keeps its `{Param}` segments (`'@claude_code/sessions/{SessionId}/timeline'`). Repeatable, and composes with `--files` (which routes are eligible) and `--case` (which states each renders under). A route that matches nothing fails the run rather than rendering nothing.
- `--case <json>` — a specific state combination to validate, e.g. `'{"route":"services/{ServiceName}","params":{"ServiceName":"checkout"}}'`. Repeatable. A case **selects** its route the way `--route` does, and a route selected only by cases renders those cases rather than its sampled default — so `--case` on one route checks that route alone.
- `--window <duration>` — sets the requested history limit for online validation (e.g. `5m`, `1h`; default `15m`). Online validation checks that queries run. A shorter limit reduces the data read. For each frame or page state, validation reads the last part of its range, up to this limit. The range comes from the `from` and `to` values in a `--case` URL or the route's `settings.default_timerange`. Workflow dry runs use their latest scheduled occurrence, capped to this limit. A workflow with `schedule: false` uses the range ending now. Queries that initialize `appears`, `disappears`, and `value_change` detections use up to this limit. Burn-rate and `changes` detectors use whole buckets. Burn-rate history keeps at least one bucket; `changes` history keeps at least `2 × min_segment_size + 1` buckets (11 hours for `interval: "1h"` and the default `min_segment_size`). Detector settings and SLO windows do not change. Materialized burn-rate windows remain incomplete when the sampled data does not cover them. The limit does not change arbitrary query expressions or explicit SQL bounds. For parameterized routes, validation samples unset parameters together from one row that matches the parameters a case sets. It searches the capped range first, then the route's full range. Sampling skips values used by a concrete route beside the pattern, such as `checkout` for `services/{ServiceName}` when `services/checkout` exists. If no other matching value has rows, validation retries with those values included. The route renders at the range that supplied the values. Routes with no matching row in either range are skipped; use `--case` to provide the parameters.
- `--concurrency <n>` — run up to N frame states, workflow previews, or workflow guides in parallel within each phase (default 4). Applies to whole-workspace, `--files`, and `--changed` runs. The engine attributes handled errors to their frame. With concurrency above 1, escaped RxJS errors and unhandled rejections fail the render phase and appear as suite errors without a source frame. Use `--concurrency 1` to attribute escaped render errors to the active frame.
- `--progress <spinner|lines>` — how validation reports what it is doing. `spinner` redraws one line naming the frame state or workflow that has been running longest, its position in the run, its elapsed time and the number of failures so far. `lines` prints a line per finished frame state or workflow (`ok` or `FAIL`, its position, and its duration), plus a line every 5 seconds for one still running; each line names its item, so the output stays readable with `--concurrency`. Defaults to `spinner` on a terminal and `lines` otherwise. Whole-workspace tests print failures as each state or workflow finishes, above the live status. The final report names up to five failing targets, ranked by failed-state count, and counts passed, failed, and skipped checks. Skips are grouped by reason.
- `--more-progress` — show individual skipped items and add a start line per item and, on each finished line, the window it read (and whether it widened to find a param value), its params and its phase timings; for a workflow, its window, interval and pipeline passes. Selects `--progress lines`.
- `--no-round-timerange` — render online states at the exact window. By default each query's window expands to the bucket grid for its range length, as in the app.
- `--no-triggers` — render each page as loaded, without opening the drawers its triggers embed.
- `--no-overrides` — skip [`.overrides` overlays](../workspace/ownership-and-git.md#overrides-overlays). Validation applies them by default. Pass this flag to validate the frames as shipped.

Runtime diagnostics include the authored file, line, and column when a source resolves, including template and override files. Workflow errors identify the workflow ref and checkpoint separately. Timeout details identify the unfinished checkpoint, pending checkpoint or progress writes, suspended node types, and available source locations, bounded to the terminal size; a suspended node does not by itself establish why its work is waiting.

Frame tests check view schemas and rendering. They do not scan raw series to verify measure identity, monotonicity, or `nullable: false`.

`--route` and `--case` narrow the **online render**; static validation still covers the whole workspace, and a static failure anywhere still gates the render. Use `--files` to narrow both. Rendering the workspace against live data takes minutes, so name the route you are working on:

```sh
noemata test --route '@claude_code/sessions/{SessionId}/timeline'
```

#### Per-edit validation hook

When the Claude Code integration is installed, `noemata compose up` writes a `PostToolUse` hook that runs `noemata validate --hook` after every edit — re-validating just the frames the edit invalidates (the same dependency-graph resolution as `--files`) and feeding any errors back to the agent, so it fixes them before finishing.

The hook is written to the repo/workspace root's `.claude/settings.json` — the git repo root, else the `noemata.projects.json` directory, else the project directory — since that's where Claude Code resolves settings from. That way the hook loads even when the project is a subdirectory, and one root hook serves every project in the repo (the mode is resolved per edit from the edited file's project). Because the hook is shared, it stays installed while _any_ project in the repo requires it, and is removed once none do. It's merged alongside your own hooks (never replacing them) and left untouched if the file isn't valid JSON. When that root is outside the repository — no git tree, but a `noemata.projects.json` directory above the project — [`--no-external-edits`](#configuration-flags) skips the write.

The hook invokes the CLI that belongs to the tree it validates rather than whichever one is on `PATH` — a `PATH` install is a different build whose block schema can drift from the tree's. When the root owns the running CLI (a source checkout, or the root's own `node_modules/noemata`), the command addresses it through `$CLAUDE_PROJECT_DIR`, so the committed `settings.json` stays portable, resolves per checkout, and pins the version the project declares. A root with no CLI of its own uses the `noemata` on `PATH`, falling back to the running CLI's own path when nothing is installed there.

Control the hook per project with `integrations.installed.claude_code.hooks.validate_frames_on_edit` in [project config](project-config.md#integrations): `offline` (default; static-only, no backend needed), `online` (also renders against the live stack), or `none` (don't install it).

### `workflow`

```sh
noemata workflow list [--path <glob>]... [--owner <route> [--subtree]] [--project <path>]
noemata workflow <enable | disable> <@frames/path.workflows.json#name> [--project <path>]
noemata workflow create <@frames/path.workflows.json> [--name <name>] [--template <ref>] [--params <json>] [--title <text>] [--schedule <json>] [--disabled] [--dry-run] [--project <path>]
```

- `list` — print each workflow's state, ref, and title from the checkout's `*.workflows.json` files. Disabled workflows are included. Listing errors are reported, and the command exits `1` when any occur. The command does not connect to the database.
- `enable <ref>`, `disable <ref>` — set `enabled` for the workflow named by `<path>#<name>` in the checkout. Use the workflow file path, such as `@frames/services/index.workflows.json#error_rate`. The command writes to `.overrides.json` when an installed pack manages the file, an override defines the entry, or the base file lacks the entry. It edits other files in place. The result identifies the file and whether the change applies on publish or immediately for workflows in a `.local` directory. The command exits `1` when the ref names no workflow or the target changes during the write. It does not publish. The `+/manage/workflows` page provides the same enable and disable actions in the browser.
- `create <path> [--name <name>] [--template <ref>] [--params <json>] [--title <text>] [--schedule <json>] [--disabled] [--dry-run]` — adds a template-based workflow to the `*.workflows.json` file at the workspace path, creating the file when absent. On a terminal, the command prompts for omitted values, including the title and interval. `--params` takes a JSON object; `--schedule` takes a schedule object such as `'{"every": "5m"}'`, or `false` for a workflow without one. A non-interactive run with a missing required value exits `1` and names the flag to pass. The command refuses pack-managed files, files of another kind, and duplicate names. `--dry-run` prints the entry without writing it. The entry applies on publish, or immediately in a `.local` directory. The command does not publish.

The list commands accept the same filter as the [workspace catalog expressions](../pages/expressions/queries.md#workspace-catalogs). `--path <glob>` lists only files that match a workspace path glob; repeat it to add patterns, and prefix a pattern with `!` to exclude matches. `--owner <route>` lists only files hosted by a frame, such as `services/checkout`, and files in a `{Name}` directory that matches it, such as `services/{ServiceName}/`. `--subtree` adds files hosted by routes below the owner and requires `--owner`. Each entry in the result has the columns of the matching `@expr/from_*` expression.

### `publish`

```sh
noemata publish [--project <path>] [--message <text>] [--force] [--bump-required-version] [--adopt-tables] [--dry-run] [--restore-head <id>] [--verbose]
```

Publish creates the next deployment revision from changes in the working directory. It compares each file with the version recorded in `.data/tracked.json` at the last fetch or publish. Edited and added files replace their published versions. For changed files whose kind uses `$schema`—frames, pages, templates, workflows, resources, connectors, and their overlays—Publish adds the key when it is missing and writes the rewritten file to disk. Deleted files leave the revision. Other published files remain, even when their disk copies are older. Files in `.local` folders and env files (`.env`, `.env.*`) are excluded. The server does not serve env files or the `.data` directory.

Publishing is how a change reaches the shared workflows and the other users of a deployment: they read the published revision, while the disk is a draft that only the local server serves. It connects to the deployment directly, so no server needs to be running — a checkout and, for a store, a reachable database are enough. The revision records who published it, the message, and the noemata version.

Publish validates the frames and prints validation findings and the resource plan. It asks for approval to adopt existing tables without an owner and to raise the required Noemata version. After all required approvals, it publishes the draft. Declining an approval publishes nothing and exits `1`.

A path that changed both on disk and in the deployment since this checkout last fetched or published it is a conflict. Publish refuses a draft with a conflict, lists the paths, and exits `1`, including in a dry run. Resolve conflicts with [`resolve`](#resolve) first. A revision replaces the head by compare-and-swap. If another revision is published after planning, publication is refused because the deployment changed; publish again to retry.

Each revision holds `.settings.json`, which records resolved values from the project config. The CLI writes the file into the project directory from `noemata.json` and the loaded integrations. `init`, `compose up`, `integration reinstall`, `integration add`, and `integration remove` write it. `publish` rewrites it before planning the revision. A dry run plans with the same values and leaves the file on disk unchanged. The file holds:

- `db.clickhouse.cluster` is the cluster name, `default` when unset, or `null` when the config sets `false`.
- `integrations.<id>` holds the settings of an enabled integration that its manifest lists in `revision_settings` and `integrations.installed.<id>` sets, such as `integrations.clickhouse.compatibility`.

A draft on disk serves `.settings.json`, and publications record it. A changed settings file therefore creates a revision. Drafts reject writes to the file, including edits in the browser. A file-store draft does not hold the file, so publications from that draft keep the deployment's settings file. Noemata adds `.settings.json` to the project's managed `.gitignore` block.

Each revision records the lowest schema version, starting with its parent's version, whose schemas accept every file in the revision. An instance that does not serve that version refuses to start; a running instance returns `503` for file requests and pauses workflow scheduling. A publication that raises the required version needs confirmation. `noemata publish` asks in a terminal and refuses outside a terminal unless you pass `--bump-required-version`. See [Upgrading a shared deployment](../workflows/operations.md#upgrading-a-shared-deployment).

After an upgrade to a build that stopped serving the deployment's schema version, `publish`, [`fetch`](#fetch) and [`resolve`](#resolve) still read the head; every other command and the server refuse it. `noemata publish --bump-required-version` then publishes a revision at a version the build serves, also when no file changed. Validation uses the new schemas, so fix the files it rejects first; `noemata fetch` writes files that exist only in the deployment to disk.

- `--message <text>` (`-m`) — the message recorded on the revision (defaults to `Publish`).
- `--dry-run` — validate the revision and summarize file and resource changes, unpublished local files, and the open alerts that workflow changes retire. It does not write files or install resources. A dry run asks the questions a publication asks and is refused by what refuses a publication: a conflict, a validation error, or a declined or missing approval.
- `--force` — publish without validating the frames. The revision keeps the deployment's required Noemata version, or records the oldest version this build serves when the deployment is below it. By default every frame of the planned revision, the disk over the files it retains, is validated first and **nothing is published if any fails**, so a schema violation can't reach the revision, where `noemata validate` (which reads disk) would no longer see it. Publish does not render frames against the live backend; run [`test`](#test) for that before you publish.
- `--bump-required-version` — publish a revision that raises the deployment's required Noemata version or records different schemas for the served schema version. Without the flag, publish asks for confirmation in a terminal and refuses outside a terminal, in a dry run too.
- `--adopt-tables` — record the deployment as the owner of each existing table without an owner comment that a `managed: true` [`table` entry](../accelerators/database-resources.md#publishing-tables) declares, and apply the entry to the table. Without the flag, publish prints the plan and asks for approval in a terminal, and refuses outside a terminal, in a dry run too.
- `--verbose` — print individual file changes, diagnostic logs, and every database resource step. `--debug` and `--trace` include this detail. Default output shows status indicators and file and resource counts; actionable diagnostics and confirmation prompts remain visible. Redirected output uses plain status lines.

`noemata publish preview [--changed] [--no-validate] [--kind <kind>]... [--path <glob>]... [--owner <route> [--subtree | --imports]] [--project <path>]` compares the definitions of workflows, resources, connectors, and secrets in the checkout with the served revision. It prints each object that the draft adds, modifies, or deletes, then validates the compared files and prints the findings. Run [`status`](#status) for the file changes and conflicts. Each object has a definition key, a hash of its materialized definition: workflow and resource keys include the view of the host frame and the documents it reads. The key of a `table` entry covers its name, `enabled`, and its fields. An object is modified when its key changes. A file whose objects can't be resolved in a revision is listed, and its objects are not compared. The preview fails when the checkout has a conflict or when this build does not serve the deployment's revision. A file that is not valid JSON is listed as unresolved and reported as a validation finding. It does not write files or install resources. When the served or the proposed revision has an enabled `table` entry and `--kind` does not exclude `resources`, the preview compares every enabled `table` entry of the checkout with the database as the current user. It prints the refused entries, the notices, the tables a publication would adopt after approval, the statements that a publication would run, and the tables it would release, and exits `1` when an entry is refused. `--changed` compares and validates only the files that the checkout's changes affect, following the dependencies that [`validate --changed`](#validate) follows. `--no-validate` skips validation. `--kind` limits the preview to `workflows`, `resources`, `connectors`, or `secrets`, and reads and validates only the files that declare them. `--path`, `--owner`, and `--subtree` limit the compared and validated files as they do for [`workflow list`](#workflow). `--imports` with `--owner` also compares the files hosted by routes below the owner and by the frames whose views they import, directly or through other imports, as `filter.owner: "imports"` selects them. `@expr/from_workflows` with `plan: true` runs the same comparison for its `Change` column, including in a frame rendered by `noemata run`. Use `--dry-run` above to plan database resources and the open alerts that workflow changes retire.

A publication that bumps a workflow's `version`, disables it, or deletes it reports the open alerts the scheduler retires because of the change. See [Versioning a workflow's state](../workflows/operations.md#versioning-a-workflows-state).

Publication requires installation of every declared [database resource](../accelerators/database-resources.md#installing). Unsupported declarations and missing DDL grants block publication, including with `--force`. Publish again to resume an interrupted installation, even when no files changed. Entries declared `async: true` require their initial installation before publication and finish their backfills and mutations afterwards.

`--restore-head <id>` recovers a deployment whose head was lost. It installs the stored revision's resources before restoring the head and resumes unfinished work when that revision is already served. It uses the same resource installer as `resource reinstall`. It publishes no draft changes and creates no revision. A different existing head makes recovery fail. Use `--dry-run` to inspect the resource plan without writing. Recovery cannot be combined with `--message`, `--force`, or `--adopt-tables`, and does not adopt a table. Resources declared `async: true` finish their backfills and mutations after the head is restored.

Exits `0` on success (including when there was nothing to publish), `1` on a validation failure, a conflict, a deployment that changed since the plan, a deployment nobody initialized, rejected or insufficient credentials, an unreachable database, or a project with no disk to publish from.

### `resource`

```sh
noemata resource <list | plan [--revision <id>] | reinstall [--dry-run] | prune [--dry-run] | status> [--verbose] [--project <path>]
noemata resource <enable | disable> <@frames/path.resources.json#name> [--project <path>]
noemata resource create <@frames/path.resources.json> [--name <name>] [--template <ref>] [--params <json>] [--disabled] [--dry-run] [--project <path>]
noemata resource analyze [--window <duration>] [--resource-ref <ref>]... [--resources <json>] [--no-disabled] [--by declaration|consumer] [--demands <json>] [--query-executions <json>] [--project <path>]
```

Inspect and clean up the [database resources](../accelerators/database-resources.md) declared by the deployment's revisions. `list` reads the checkout without connecting to the database. The other commands run as the [current user](#connecting-to-clickhouse). `noemata publish` also installs the resources.

- `list [--path <glob>]... [--owner <route> [--subtree]]` — print each resource's state, ref, kind, and table from the checkout's `*.resources.json` files. Disabled resources are included. Listing errors are reported, and the command exits `1` when any occur. `--path`, `--owner`, and `--subtree` select files as they do for [`workflow list`](#workflow).
- `enable <ref>`, `disable <ref>` — set `enabled` for the resource named by `<path>#<name>` in the checkout, using the same file and overlay rules as [`workflow enable`](#workflow). The change takes effect on publish, which installs or retires the resource. The command does not connect to the database.
- `create <path> [--name <name>] [--template <ref>] [--params <json>] [--disabled] [--dry-run]` — adds a template-based resource to the `*.resources.json` file at the workspace path, creating the file when absent. On a terminal, the command prompts for omitted values. `--params` takes a JSON object. A non-interactive run with a missing required value exits `1` and names the flag to pass. The command refuses pack-managed files, files of another kind, and duplicate names. `--dry-run` prints the entry without writing it. The entry takes effect on publish. The command does not publish.
- `analyze [--window <duration>] [--resource-ref <ref>]... [--resources <json>] [--no-disabled] [--by declaration|consumer] [--demands <json>] [--query-executions <json>]` — report which recorded statements each checkout `rollup` or `column` declaration answers, with whole-statement costs by page and workflow. By default, the command reads demand records from `plan_demands` and grouped execution costs from `statement_costs`, both in `@noemata/views/db_statements`, over `--window` (default `24h`) using the current user. Both tables read Noemata logs and traces from the project's ClickHouse. Pass JSON with `--demands` and `--query-executions` to skip database reads; each execution object's `server_ms` is summed server time in milliseconds. Disabled declarations are analyzed as enabled; `--no-disabled` omits them. `--resources` accepts a JSON list of `{ ref, enabled, resource }` declarations to add or replace; each ref's resources-file path determines its host frame. Repeat `--resource-ref` to limit the report to named declarations. By default, rows list declarations answered or skipped by analyzed plans, ordered by answered-plan server time (`Server ms`) and then ref. With `--by consumer`, rows list pages and workflows by server time and the declarations that answer their plans. The report also counts other declarations and executions it could not analyze. See [Analyzing recorded statements](../accelerators/database-resources.md#analyzing-recorded-statements).
- `plan [--revision <id>]` — print the database objects that converging to the head revision, or to another revision, would change, per physical table. Each line names the declaring entry and file. A `table` entry is followed by the statements that create or change its table, and the plan lists the refusals, notices, adopted tables, and released tables of `table` entries. `--verbose` prints every step with physical object names, as `publish --verbose` does.
- `reinstall [--dry-run]` — resume or repair the served revision’s resources without publishing draft files or creating a revision. The command keeps installed resources and runs missing steps. Use `--dry-run` to review the plan.
- `prune [--dry-run]` — retire undeclared rollups and recorded `__nm_*` objects. Drop retired objects after seven days. Leave unrecorded objects in place. Use `--dry-run` to review the plan.
- `status` — print the ledger for each table in the head revision or the file store.

### `status`

```sh
noemata status [--project <path>]
```

Lists files a publication would add, modify, or delete, conflicts, local files excluded from publication, and any required Noemata version bump. It also counts paths the checkout would take from the latest revision. For an `fs.remote` checkout, run [`fetch`](#fetch) to write those revision versions to disk. The command reads the deployment without changing it. Browser workspace pages show the same draft status.

Exits `0` when the checkout has no conflicts, and `1` when it has conflicts. Resolve them with [`resolve`](#resolve).

### `fetch`

```sh
noemata fetch [--project <path>] [--accept-ours | --accept-theirs] [--dry-run]
```

Write the deployment's latest revision to the files of the checkout. `fetch` is the reverse of [`publish`](#publish). Requires `fs: remote` and the same [credentials](#connecting-to-clickhouse).

Each file that still has the version this checkout last fetched or published, as recorded in `.data/tracked.json`, is updated to the revision's version. Fetch writes the files the revision added and removes the files it deleted. A file you changed, added or deleted stays as it is, and fetch reports it as a local change for the next publish. A path that both you and the revision changed is a conflict.

A local server that drafts on disk ([`compose up --edit`](#compose-up), or `fs.remote.disk`) makes the same updates each time a revision is published, and keeps your version of a conflicting file. Use fetch for a checkout with no server running.

- `--dry-run` — list what would be written to disk, then exit without touching the workspace. In a terminal, it asks about each conflict and lists the chosen versions. Outside a terminal, it fails on conflicts unless `--accept-ours` or `--accept-theirs` is set.
- `--accept-theirs` — take the revision's version of every conflict: overwrite the local copy, or **delete** it when the revision no longer has the path.
- `--accept-ours` — keep the local version of every conflict, so the next publish publishes it.

Without either flag, fetch asks about each conflict in a terminal. Outside a terminal, a conflict stops the whole fetch.

Exits `0` on success (including when there was nothing to fetch), `1` on an unresolved conflict, a deployment nobody initialized, rejected or insufficient credentials, an unreachable database, or an `fs: local` project, whose deployment is on disk.

### `resolve`

```sh
noemata resolve [<path or glob>...] [--ours | --theirs] [--project <path>]
noemata resolve --discard <path or glob>... [--project <path>]
```

Choose between the checkout's version and the deployment's version of each conflict. Without paths, `resolve` resolves every conflict. With paths, it resolves the conflicts at the matching paths. A path can be a glob pattern, such as `'@frames/services/**'`. Quote a glob pattern so the shell passes it unexpanded, because the shell cannot match a file you deleted locally. In a terminal without `--ours` or `--theirs`, `resolve` asks for each path whether to keep your version, take the deployment's version, or show the difference. A path you skip stays as it is.

- `--ours` — keep the local version and record the deployment's version as its new base, so the next publish publishes your version.
- `--theirs` — take the deployment's version: overwrite the local copy, or **delete** it when the deployment no longer has the path.
- `--discard` — take the deployment's version of each matching path, whether or not the path conflicts, which discards your changes. `--discard` requires at least one path and cannot be combined with `--ours` or `--theirs`.

When a file changes while its path is being resolved, the path keeps its local version and is reported. Requires the same [credentials](#connecting-to-clickhouse) as publish and fetch.

## Connecting to ClickHouse

`run`, `test`, `publish`, `fetch`, `resolve`, `resource` and `init` connect directly to the project's ClickHouse. Each command reads the current user's credentials from `NOEMATA_USERNAME` and `NOEMATA_PASSWORD` in `.env`. It checks those credentials before connecting, and runs every statement as the current user. Revisions are recorded under the current user's username. Each command uses the database and table prefix in project config. No command reads the server's `api.authentication` or the instance identity; only `compose up` passes the instance identity to the services it starts.

The current user needs the grants of the command:

- **`init`, `config` and `compose up --yes` need operator grants.** They create the deployment database, the file store's tables, and the sessions and coordination tables where the server config uses them. [Schema upgrades](../workflows/operations.md#schema-upgrades) lists the grants.
- **`publish` needs publish grants**: `INSERT` on the file store's tables, and with ClickHouse Keeper coordination `SELECT`, `INSERT`, `ALTER UPDATE` and `ALTER DELETE` on the [coordination table](../connect-data/connect-a-database.md#grants-on-the-coordination-table). Installing resources needs the DDL grants listed under [database resources](../accelerators/database-resources.md).
- **`resource reinstall` and `resource prune` need the DDL grants** listed under [database resources](../accelerators/database-resources.md). `resource prune` also needs `SELECT` on `system.processes` when its plan includes a rollup drop, including in a dry run. With ClickHouse Keeper coordination, these commands need `SELECT`, `INSERT` and `ALTER UPDATE` on the coordination table when they take the installation lock. `resource plan`, `resource status`, and dry runs need `SELECT` on the table.
- **`fetch`, `resolve`, `run` and `test` need `SELECT`** on the tables they read. With ClickHouse Keeper coordination, `fetch` and `resolve` also read the coordination table.

A command reports one error when ClickHouse rejects an account or cannot be reached. Two commands check the current user before work that does not run ClickHouse statements as that user:

- `screenshot` checks the current user before requesting a capture, because the server runs the page's queries. A server with `api.authentication: none` has no user to check.
- `publish` with `fs: local`, which writes to disk and opens no connection to the file store. The revision is recorded under the current user's username. A `--dry-run` skips the check.

Publish and fetch report whether ClickHouse rejected an account or denied a statement. ClickHouse checks grants when each statement runs. A `SELECT`-only user can read the current state, but publishing fails when ClickHouse rejects the `INSERT`. No revision is published.

## Configuration flags

Setup asks whether to enable workflow scheduling. The default is yes, unless a
previous choice exists or the project drafts on disk against a deployment in
the store (`fs.remote.disk`). `--yes` accepts the default. This writes `workflows.enabled` and allows the installed
packs' enabled rules to run. Existing site-specific opt-in rules stay disabled.
Under `fs: local` it then asks which workflows to run, the published ones,
your local ones, or both, and writes `workflows.selection`. For a disk draft
over a file-store deployment, setup writes `local` without prompting unless
the project selected `non_local`.

`init`, `config`, and `compose up` share the flags that drive the setup wizard and the integration install that follows it. `compose up` uses them only when it configures the project. The `integration` subcommands that install take `--no-skills`, `--no-external-edits`, and, except for `watch`, `--validate`. [`server`](#server) takes none of them.

- `--yes` (`-y`) — accept the setup defaults without prompting: local ClickHouse with its default user, files on disk, self-signed HTTPS, and detected integrations. Required to configure without a terminal. The wizard skips every prompt, including permission for integrations to edit config outside the repository and whether to install agent skills. Both options stay enabled unless you pass `--no-external-edits` or `--no-skills`, or set `integrations.external_edits` or `skills` in project config. For `compose up`, `--yes` also initializes an unready deployment without confirmation.
- `--tls <mode>` — the TLS backend used when configuring (requires `--yes`): `self-signed` (default; encrypted HTTPS/HTTP-2 with a browser warning), `mkcert` (browser-trusted, but the CA install needs a terminal), or `none` (plain HTTP).
- `--no-skills` — install everything except the integrations' skill packs (`.claude/skills/`, `.agents/skills/`, …). They install at the repository root, where coding agents look for them, so one set serves every project in the repo. This overrides the project's `integrations.skills` config for the run — the only setting that governs them; `--no-external-edits` does not, since they never leave the repository. The wizard asks once, when they would land above the project directory, and records a decline as `skills: false`.
- `--no-external-edits` — skip integration edits outside the repository and skip installing the menu bar app. The flag overrides `integrations.external_edits` for the run; integration edits inside the repository still apply. Registry writes and skill-pack installation have separate flags: [`--no-register`](#configuration-flags) and `--no-skills`. Binary caches (`~/.noemata/bin`, `~/.clickhouse/versions`) and `mkcert -install`'s system trust-store change are also unaffected.
- `--register` / `--no-register` — whether `init` and `config` add the project to `~/.noemata/registry.json`, which the [menu bar app](#tray) lists. Overrides the project's [`register`](./project-config.md#register) setting (true when unset) for the run.
- `--validate` / `--no-validate` — statically validate the frames the integration install wrote, plus everything that references them (the same dependency-graph resolution as `validate --files`), before finishing. Needs no running backend. On by default for `init`, `config`, and the `integration` subcommands that install. [`test`](#test) renders frames against the live backend. A failure exits non-zero and leaves the written files in place.

## Workflow credentials

### `connector`

```sh
noemata connector list [--path <glob>]... [--owner <route> [--subtree]] [--project <path>]
noemata connector <enable | disable> <@frames/path.connectors.json#name> [--project <path>]
noemata connector create <@frames/path.connectors.json> [--name <name>] [--template <ref>] [--params <json>] [--disabled] [--dry-run] [--project <path>]
noemata connector test <@frames/path.connectors.json#name> [--input <file.json>] [--dry-run] [--project <path>]
```

`list` prints each connector's state, ref, and template from the checkout's `*.connectors.json` files. Disabled connectors are included. Listing errors are reported, and the command exits `1` when any occur. `--path`, `--owner`, and `--subtree` select files as they do for [`workflow list`](#workflow).

`enable <ref>` and `disable <ref>` set `enabled` for the connector named by `<path>#<name>` in the checkout, using the same file and overlay rules as [`workflow enable`](#workflow). The change takes effect on publish, or at once for a connector in a `.local` directory.

`create <path>` adds a template-based connector to the `*.connectors.json` file at the workspace path, creating the file when absent. It accepts the flags and follows the rules of [`workflow create`](#workflow). For a `secret` form field, the command prompts for the path of a `*.secret.json` declaration and binds the parameter with `@expr/secret`. The entry applies on publish, or immediately in a `.local` directory.

`test` invokes a connector from the current checkout as the step of an isolated
workflow. It first prints the availability of every credential the connector
reads, as `secret status` reports it, and stops before any request when a
credential is `missing` or `deleted`. Normal execution then sends real HTTP
requests using the host destination policy and credential stores. `--dry-run`
also stops when a credential is `missing` or `deleted`. It then reports
redacted metadata and stops at the first request without reading credential
values or sending traffic. A connector
that starts agent sessions with `@expr/agent_session` fails with and without
`--dry-run`, because the CLI starts no sessions. `--input`
is a JSON object validated against the connector's `input` schema; it defaults
to an empty object. A configured, reachable ClickHouse backend is required.
Response payloads and expression logs are not printed or saved; emit delivery
is disabled.
See [Set up and test connectors](../workflows/test-connectors.md).

### `secret`

```sh
noemata secret set <@frames/path.secret.json> [--file <path> | --stdin] [--trim]
noemata secret status <@frames/path.secret.json> [--revision <id>]
noemata secret list [--path <glob>]... [--owner <route> [--subtree]]
noemata secret delete <@frames/path.secret.json> [--revision <id>] [--yes]
noemata secret create <@frames/path.secret.json> [--env <NAME>] [--description <text>] [--dry-run]
```

All subcommands accept `--project <path>` (`-p`). Paths are explicit workspace
paths rooted at `@frames/`, including `@frames/.local/` for personal secrets.

- `create` writes a declaration at a path that does not exist yet. Without `--env`, the command creates a managed declaration with a generated revision; `secret set` stores the value at that revision. `--env NOEMATA_SECRET_…` declares an environment credential. On a terminal, the command asks where the value lives when `--env` is omitted. It refuses an existing path and a pack-managed file. `--dry-run` prints the declaration without writing it.
- `set` reads a value from a masked prompt, protected file, or stdin, then updates
  the draft declaration. If the selected revision has no record in the credential
  store, it stores the value at that revision. Otherwise, it generates a new
  immutable revision. Input whitespace is preserved unless `--trim` is set.
  Values cannot be passed as command-line arguments.
- `status` reports whether the CLI can resolve the declaration: `available`,
  `missing`, `deleted` for a deleted managed revision, or `unavailable`. An
  environment source is checked against the CLI's environment when the server
  config allows environment secrets with `secrets.env`; otherwise its status is
  `unavailable`. An explicit revision does not require a valid declaration.
- `list` reads declarations from the checkout and prints each declaration's
  scope and status, as `status` reports it. Environment variables are checked
  without printing their values. Invalid declarations and unreadable credential
  statuses are reported, and the command exits `1` when either occurs. `--path`,
  `--owner`, and `--subtree` select files as they do for
  [`workflow list`](#workflow).
- `delete` tombstones a revision after confirmation. `--yes` confirms automation.
  It reports known workflow references in the checkout; published executions may
  differ. Declarations stay in place. Provider revocation is separate.

Storage uses the generated server configuration and project environment. Local
storage may provision its project key on first `set`. Writing, deleting, and
resolving remote shared credentials require the deployment credential key and
database access. `status` and `list` require database access but do not need the
key. Publication remains an explicit `noemata publish` operation. See
[Manage workflow credentials](../workflows/manage-credentials.md).
