# noemata

The official CLI for configuring and managing [Noemata](https://github.com/noematahq/noemata) deployments — an Observability platform where humans and agents collaborate.

## Install

```sh
npm install -g noemata      # or: pnpm add -g noemata
```

Requires **Node.js 24.15 or newer** on macOS or Linux. The package bundles the prebuilt Noemata UI server, so no monorepo or build step is needed — `noemata compose up` starts the UI directly.

## Quick start

```sh
# Create a project and run the interactive setup wizard
noemata init

# Start the configured services (ClickHouse, OTel collector, Noemata UI)
noemata compose up
```

Run `noemata` from anywhere inside a project; it resolves the nearest project directory automatically, or pass `--project <path>`.

## Commands

| Command          | Description                                                             |
| ---------------- | ----------------------------------------------------------------------- |
| `init`           | Set up an instance and create or attach to a deployment.                |
| `compose up`     | Start the configured services (ClickHouse, OTel collector, Noemata UI). |
| `server`         | Run the Noemata server in this process, attached, with no supervisor.   |
| `compose stop`   | Stop running services.                                                  |
| `ls`             | List the Noemata projects registered in this tree.                      |
| `compose status` | Show whether each service is running.                                   |
| `config`         | Run the setup wizard for an existing project.                           |
| `validate`       | Validate every frame in the workspace and report any issues.            |
| `compose kill`   | Find and stop stray Noemata processes across all worktrees.             |
| `rm`             | Unlink the project and optionally delete the files Noemata owns in it.  |

Running `noemata` with no arguments is equivalent to `noemata compose up`. Run `noemata <command> --help` for command-specific options. The table lists the main commands; the [CLI reference](https://noemata.sh/docs/reference/cli-commands/) covers every command.

### `compose up` modes

`noemata compose up` starts the prebuilt production server by default. Inside the Noemata monorepo, `--dev` serves the UI from source with hot-reload; `--prod` forces the prebuilt server. When neither is given, the mode is auto-detected (production outside a monorepo).

When run in a terminal, `noemata compose up` opens the UI in your browser once it's ready (`--no-open` to disable; `--open` to force it for agents/CI).

### Running under your own supervisor

`noemata server` hosts the server in the CLI process — one Node process instead of `compose up`'s two, roughly halving resident memory. For a container runtime or systemd, which already supervise what they start:

```sh
noemata server --project /project
```

The server command starts only the server and requires your own ClickHouse. It writes no service configs and does not respawn after a crash, so configure your orchestrator's restart policy. `noemata compose status` reports the server, and `noemata compose stop` stops it. `noemata compose kill` leaves the server running; stop its orchestrator instead.

### Non-interactive setup (agents / CI)

`--yes` configures a project with no prompts — local ClickHouse, files stored in the project directory, self-signed HTTPS, and every detected integration. No prompts also means the external-edits question isn't asked, so integrations may patch their own config outside the project unless you pass `--no-external-edits`:

```sh
noemata compose up --yes      # configure (if needed) and start, unattended
noemata init --yes    # create and configure a project
```

- `--tls <mkcert|self-signed|none>` selects TLS (default `self-signed`; `mkcert` is browser-trusted, but trusting its CA needs a terminal `mkcert -install`).

Integration content (frame packs, skills, and edits to config outside the project such as `~/.claude/settings.json`) is installed by `init`, `config`, `integration add`/`remove`, and `integration reinstall`. `compose up` writes the service configs on each start and warns when the installed content is out of date. The install-scope flags below apply to `init`, `config`, `integration reinstall`, and `compose up` when it configures the project:

- `--no-skills` installs everything except integration skill packs (`.claude/skills/`, `.agents/skills/`, …).
- `--no-external-edits` keeps every write inside the project directory — integration edits to files outside it, such as `~/.claude/settings.json`, are skipped. Overrides `integrations.external_edits`, which is where the wizard records the same decision so later unattended installs honour it.

Without a TTY and without `--yes`, commands that would otherwise prompt fail cleanly with a nonzero exit instead of hanging.

### Validating frames

`noemata validate` checks schemas and references without a backend connection. `noemata test` runs static checks and live renders. Both support `--changed` to check draft additions, edits, deletions, and their transitive dependents relative to recorded base hashes. Untracked files count as additions; an unchanged draft runs no checks. Combine `--changed` with `--files` to include additional inputs.

Static issues are grouped by file. Each issue starts with `path:line:column`, relative to the current directory, so terminals can open the file at that position.

Online validation reports runtime errors: failed queries (bad SQL, missing columns, type mismatches), expression and reducer failures, and frames that never finish loading. Each issue is reported with its location in the frame file. ClickHouse must be reachable; the Noemata server does not need to run.

- `--window <duration>` sets the widest window online validation reads (default `15m`). Each frame, page and workflow keeps the last part of its own window up to this width.
- `--progress <spinner|lines>` picks how progress is reported: a redrawn spinner line (default on a terminal) or a line per finished item (default otherwise). `--more-progress` adds start lines and each item's window, params and timings.
- `--case '<json>'` validates a frame under specific state and can be repeated — `{ "route": "<route>", "params": { … }, "url": { … }, "localStorage": { … } }`. Required params not supplied are sampled from the backend.

```sh
noemata validate
noemata test --window 1h --case '{"route":"services/checkout"}'
```

### Running a frame

`noemata run <frame-id>` renders **one** frame or page and reports both its runtime errors and what its queries cost — duration, rows and bytes scanned, server time, peak memory and cache outcome, grouped under the block that issued each query. It's the tool for working on a single dashboard, where `validate` is the workspace-wide error sweep.

The target is a route or workspace path. Static validation must pass before rendering. Each run writes a JSON report to `<project>/.data/runs/` by default, or to the path set by `--out`. The report includes a run ID, which is added to telemetry as `noemata.run.id` and can be used to retrieve the run from the backend.

- `--page '<json>'` / `--page <file>` renders an ad-hoc page against the target's view, leaving the workspace untouched — try a block before you commit to it.
- `--param <column=value>` pins a route param; required params left unset are sampled.
- `--window <duration>` overrides the page's own timerange; `--url <key=value>` seeds URL state.
- `--json` writes the report to stdout and suppresses everything else.

```sh
noemata run services/checkout
noemata run services/checkout --param ServiceName=checkout --window 15m
noemata run @opentelemetry/traces --page '{"@block/stat":{"id":"spans","title":"Spans","from":"summary","value":"SpanCount"}}'
```

### Screenshotting a frame

`noemata screenshot <frame-id>` renders **one** frame in a real browser and writes it to a PNG — for a pull request, an issue, or handing an agent a picture of what it just authored. It reuses the project's running server when one is answering and starts a short-lived one otherwise, drives the chrome-less `/render` route (no nav bar, top bar or side panel), and captures once the frame's render stream has fallen quiet.

`run` cannot produce this: layout is an input to a frame's own rendering — a plot suspends until it has a measured size — so a headless render has no chart in it.

Static validation gates the capture as it does for `run`, before a server or browser is started; runtime errors are captured rather than gated, since a failed panel is often what you want to show.

Every PNG carries a 36px Noemata banner below the frame — the mark, the wordmark and `noemata.sh` — so an image that travels into a pull request or a chat says where it came from.

The CLI ships no browser. It drives an installed Chrome/Chromium/Edge; with none installed an interactive run offers a one-time Chrome for Testing download, and a non-interactive one (CI, a hook, an agent) fails instead. `--browser <path>` or `NOEMATA_CHROME` pins an executable.

- `--page '<json>'` / `--page <file>` renders an ad-hoc page against the target's view, taking the same shapes `run --page` takes (a bare block, or `{ page, templates, routes }`), hosted by the frame so it binds to the same view, params and timerange. There is no `--sql` or `--expr`.
- `--param` / `--url` / `--window` take the same values as for `run`, except that every dynamic segment must be supplied: this command does not sample a missing value from the database, so it refuses the route rather than capture a frame bound to an entity that does not exist.
- `--width` / `--height` / `--scale` set the emulated viewport (defaults `1600`×`1000` at `2`×). Captures are viewport-sized, not full-page: a `height: fill` panel has no footprint without a viewport. `--height` is the height the frame lays out against; the Noemata banner adds 36px below it.
- `--out <path>` overrides the default `<project>/.data/screenshots/<route>-<timestamp>.png`.
- `--keep-browser` leaves the project-scoped headless browser open. Later captures reuse it, and a new `--page` value for the same route and dev/prod mode replaces the block without refreshing. Pass the flag on intermediate captures and omit it on the last one to close Chrome.

`--page` content travels over CDP instead of the render URL, so large inline blocks and files are not constrained by URL/header limits. `--timeout` covers navigation as well as the settle wait.

```sh
noemata screenshot services/checkout --param ServiceName=checkout --window 24h
noemata screenshot @clickhouse --width 1280 --out shots/clickhouse.png
noemata screenshot @clickhouse --page draft.page.json --keep-browser
```

## Project configuration

Noemata owns its project directory and lays it out like this:

```
noemata.json          project intent (which services to manage and how) + marker
noemata.lock.json     pinned binary versions
@frames/              your frames and other deployment files
config/               generated service config (committed: the *overrides* stubs)
  server/             server.yml (generated) + server.overrides.yml (your overrides)
  clickhouse/         config.xml, users.xml, config.d/ (+ config.d/zz-overrides.xml stub)
  collector/          collector.yml + overrides/ (+ overrides/zz-overrides.yml stub)
.data/        local state: schemas, run/, log/, tls/, data — all gitignored
```

`noemata init` / `noemata config` create and update these for you. To override a generated config, edit the empty `*overrides*` stub next to it (e.g. `config/server/server.overrides.yml`) — it's loaded after the generated file and wins.

`noemata.json` and supported frame, page, templates, workflows, resources, and connectors files under `@frames/` carry a `$schema` pointing to a JSON Schema under `.data/schemas/`, so editors validate and autocomplete them. `noemata compose up`, `init`, and `config` add `$schema` as the first key when one is missing. The schemas — like everything else under `.data/` and the generated bases under `config/` — are gitignored and regenerated on every `noemata compose up` / `config`. `.env` is gitignored too; on a fresh checkout, editor validation starts after the first run.

`noemata init` retries an unfinished deployment creation until generation 0 is served. For an existing deployment, it attaches the instance without publishing a revision or retrying resources. With `fs.remote.disk: true`, it materializes the served revision while preserving local edits. Use `noemata publish` for later installation retries, or `noemata publish --restore-head <id>` to repair resources and restore a lost head without publishing draft files. `noemata config` and `noemata compose up --yes` prepare storage for existing deployments.
