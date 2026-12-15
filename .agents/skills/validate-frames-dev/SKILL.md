---
name: validate-frames-dev
description: Run the Noemata CLI in dev mode to author and validate changes to frames and `@block/*` definitions against live data. Covers `noemata compose up`/`pnpm dev-local`, `noemata integration watch`, local-vs-remote ClickHouse, worktree port allocation, killing/restarting stray processes, and the URLs where frames render. Use when asked to "run the app to check a frame", "validate a frame/block change", "start noemata dev", or to view/debug a frame in the browser.
---

# Validating frame & block changes in dev mode

For a frame or `@block/*` change, edit the frame JSON and run
`noemata validate --changed`. This static check works without a running stack.
Use `noemata test --changed` for live checks of draft additions, edits, deletions,
and their transitive dependents. Both commands compare draft files with recorded
base hashes; untracked files count as additions and an unchanged draft runs no
checks. Combine `--changed` with `--files <path|glob>` to add explicit inputs. Then run
`noemata run <frame-id>` to render the frame against the live backend and review
per-query timings. Start the local stack and refresh the browser when you need
to inspect the rendered page. `pnpm dev-local` and `pnpm dev-ws` run
`noemata integration watch`. The watcher installs enabled integration packs at
startup and reinstalls them when their frame or skill files change (see below).
`pnpm dev-remote` skips this installation.

`noemata run` renders one frame headlessly against the live backend. It reports
runtime errors and the rows scanned and cost for each query. Use it to catch
most SQL and expression mistakes without starting the app server or collector;
it only needs a reachable database. The `--page '<json>'` option renders an
ad-hoc page against the frame's view without writing to the workspace. Use the
browser to inspect layout, Observable Plot errors, and interactions.

The CLI lives at `apps/noemata-cli/src/main.ts`. Run it via the root scripts or
`pnpm cli <command>`.

## TL;DR

```bash
pnpm dev-local                                  # local binary CH + local collector + app + integration watch
# edit a frame, then:
pnpm cli validate --project=projects/dev-local  # static check — works with the stack down
pnpm cli run <frame-id> --project=projects/dev-local   # headless live render + query timings
# view at http://localhost:3210/@frames/<frameInstanceId>   (port shifts in worktrees — see below)
pnpm cli compose stop --project=projects/dev-local      # stop this project's stack when done
```

> `dev-local` needs no external infrastructure and starts with an empty
> ClickHouse. `dev-remote` and `dev-ws` are maintainer stacks: they need access
> to the Noemata demo cluster (a port-forwarded ClickHouse with real data).
> Maintainers swap `dev-local` → `dev-remote` (main checkout) or `dev-ws`
> (worktree) in the commands above. See
> [Which stack](#which-stack-local-vs-remote).

> `pnpm dev-local` and `pnpm dev-ws` pass `--yes`: in a checkout without a
> server encryption key in `.env`, such as a new worktree, they run
> `noemata init --yes` first, and `compose up` initializes their deployments on
> first start. `pnpm dev-ws` also upgrades the checkout's scratch deployment
> when its head uses a schema version below the newest this build serves: it
> runs `noemata upgrade --dry-run` and then `noemata upgrade`, both with
> `--yes --confirm-workflows-stopped`, and stops when either fails. It skips
> the upgrade and prints why when `projects/dev-ws` configures a deployment
> name, enables workflows, or has a running server; stop the server with
> `noemata compose stop` and start again. `pnpm dev-remote` reads the deployment served by
> `demo.noemata.sh` and does not pass `--yes`; without a key it exits and names
> `noemata init`, which asks for the demo ClickHouse account. If `compose up` lists initialization
> steps and exits `1`, update the demo before starting this project. Do not run
> `init`, `upgrade`, `publish`, `resource reinstall`, or `resource prune` on
> `projects/dev-remote` unless you intend to modify the demo.

> Use `compose stop` (project-scoped) for normal teardown. `compose kill` is a cross-worktree
> sweep — reserve it for stray processes, and see the warning below.

> **Maintainers in a worktree use `pnpm dev-ws`** instead of `dev-remote` — it avoids duplicate telemetry
> writes and global-config edits (see [Which stack](#which-stack-local-vs-remote)
> for why). The `pnpm dev-*` scripts pass `--no-external-edits` in a linked
> worktree.

## Which stack: local vs remote

There are three shipped projects under `projects/`, exposed as root scripts:

| Script            | Command                                            | ClickHouse                           | Collector                            | App port |
| ----------------- | -------------------------------------------------- | ------------------------------------ | ------------------------------------ | -------- |
| `pnpm dev-local`  | `noemata compose up --project=projects/dev-local`  | **binary (local)**                   | binary (local)                       | `"auto"` |
| `pnpm dev-remote` | `noemata compose up --project=projects/dev-remote` | **external** `http://localhost:8123` | binary (local)                       | `"auto"` |
| `pnpm dev-ws`     | `noemata compose up --project=projects/dev-ws`     | **external** `http://localhost:8123` | **external** `http://localhost:4318` | `"auto"` |

**Contributors without access to the Noemata demo cluster use `dev-local`.**
`dev-remote` and `dev-ws` are maintainer stacks. Maintainers keep a `kubectl`
port-forward of `:8123`/`:9000` open (`pnpm port-forward up`) to the demo
cluster's ClickHouse, which is **already seeded with real data**, so frames validate
against realistic data with no local ClickHouse to manage. `dev-remote` points
ClickHouse at that instance (`external` in `projects/dev-remote/noemata.json`,
default `http://localhost:8123`) and runs only the collector + app locally — no
local ClickHouse supervisor. It also enables more integration packs
(`opentelemetry`, `claude_code`), so more frames are installed out of the
box.

The external ClickHouse host must be reachable before `compose up`. `dev-remote` uses
the deployment database `noemata` in every checkout, which is the deployment
`demo.noemata.sh` serves. `dev-ws` uses a separate
`noemata_wt_…` deployment database for each worktree. Each database stores its
deployment's file store, sessions, coordination records, and rollups.
`worktree:clean --prune` drops databases for removed worktrees. If the
port-forward is down, bring it up or use `dev-local`; check it with
`curl -s localhost:8123/ping`.

For `dev-remote`:

- The project uses `fs.remote` with `disk: true`. The server writes published
  files into `projects/dev-remote`, including the demo's frames and
  `.overrides`. Git ignores these files.
- Publish source edits with `pnpm demo:publish`. The command reinstalls the
  integrations without external edits, then runs `noemata publish`; arguments
  such as `--dry-run` go to `publish`. If the publication requires confirmation
  because the checkout has different schemas, deploy the demo from that commit
  first (`./deploy.sh gke` in the maintainers' private `noemata-demo` deployment repository).
- `pnpm dev-remote` and `pnpm all` skip integration installs into
  `projects/dev-remote`. Its installed integration files therefore stay at the
  demo's published revision until you run an install command. `pnpm demo:publish`
  installs source packs and publishes them. `noemata integration reinstall` and
  `noemata integration watch` install source packs without publishing them.
- The server runs the workflows in `.local` folders only
  (`workflows.selection: "local"`) and keeps their state under `.data/`.

**`dev-ws` is the workstream (worktree) variant of `dev-remote`.** Same
external ClickHouse, but it sets `integrations.external_edits: false`
(no writes outside the project — the user's global `~/.claude/settings.json`
OTEL endpoint is left alone) and configures the collector as `external`
pointing at the main checkout's collector (OTLP HTTP `http://localhost:4318`;
the main tree also listens on gRPC `4317`). `compose up` therefore starts no collector
in the worktree — host telemetry (Claude Code transcripts, hostmetrics, …) is
ingested exactly once, by the main tree's collector, instead of once per
running worktree stack. Prefer it whenever you run the stack from a worktree;
it requires the main checkout's stack (or at least its collector) to be up for
new telemetry to flow, but frames render fine against already-ingested data
without it.

**`dev-local` is the self-contained stack** and needs no remote:
`noemata compose up` brings up a local ClickHouse binary, a local OTel collector, and
the noemata-app server — no external dependencies, reproducible,
and you can feed it data through the local collector (OTLP HTTP `4318` / gRPC
`4317`, base ports; shifted per worktree). Frame changes are validated against a
database you fully control, but it starts **empty** — you author/send the data.

Plain `pnpm dev` runs **only** the noemata-app server (`pnpm --filter=noemata-app
dev`) and expects ClickHouse + collector to already be up. Prefer a full `noemata
compose up` (`pnpm dev-local`, or `pnpm dev-remote` for maintainers) so the whole stack starts together.

## Watching integration packs

Frames ship two ways:

- **Workspace frames** you author live in the project at
  `projects/dev-local/@frames/<id>/index.frame.json`. The running server's own
  workspace watcher picks these up — just save and refresh the browser.
- **Bundled integration frame packs** live in the CLI source tree at
  `packages/integrations/<integration>/frames/*.frame.json`
  (and `*.templates.json`). These are _installed_ into the workspace's `@frames/`
  by `noemata init` and `noemata integration reinstall`, so editing the source
  alone does nothing while the server runs.

`noemata integration watch` installs enabled integrations at startup and
reinstalls their packs when source files change. It watches the shipped
integrations and the `frames/` and `skills/` directories of linked integration
packages. `pnpm dev-local` and `pnpm dev-ws` run the watcher beside
`compose up`; the watcher stops when `compose up` exits. `pnpm dev-remote` skips
the watcher. To watch integration packs while `noemata compose up` runs, start
the watcher in another terminal:

```bash
pnpm cli integration watch --project=projects/dev-local
```

It installs every enabled integration, then watches `packages/integrations/`
and the `frames/` and `skills/` directories of linked integration packages (150 ms
debounce), and installs again whenever a `*.frame.json`, `*.templates.json`, or
skill file changes. The server's workspace watcher then invalidates its frame
cache. (`watchIntegrations` in
`apps/noemata-cli/src/integrations/watch_integrations.ts`.)

**Caveats:**

- `watch` only installs _pack content_. Editing an integration's `.ts` requires a
  restart of the CLI process that loads it.
- There is **no HMR**: the watcher reinstalls files and invalidates the server
  cache, but you still **refresh the browser** to see the change.
- In a worktree, pass `--no-external-edits` unless the project's config sets
  `integrations.external_edits: false`.

## Authoring a frame / block

A frame is a single `*.frame.json`: a `view` (tables/scalars) plus a `page` built
from nested `@block/*` nodes (`@block/column`, `@block/panel`, `@block/table`,
`@block/text`, `@block/frame`, `@block/use`, …). Cross-file template reuse goes
through `@block/use` with a JSON pointer into a `*.templates.json`.

```jsonc
{
  "title": "My Frame",
  "view": { "tables": { "logs": { "table": { "from": "otel_logs", "timestamp": "Timestamp" } } } },
  "page": {
    "@block/column": {
      "items": [
        {
          "@block/panel": {
            "title": "Logs",
            "@block/table": {/* … */},
          },
        },
      ],
    },
  },
}
```

After editing, **always** run static validation before relying on the browser:

```bash
pnpm cli validate --project=projects/dev-local
```

It validates every frame in the workspace and reports issues (the same check the
home page surfaces). It is a **standalone static check** — it does not need the
stack running, so it's the fastest first gate after an edit. (There is no
`pnpm validate` script; go through `pnpm cli`. Pass `--project`, or run it from
inside the project directory.)

`noemata test` runs the same static validation, then renders against the live
backend. **Always name the route** — a whole-workspace live sweep is ~4
minutes, one route is seconds:

```bash
pnpm cli test --project=projects/dev-local --route '@claude_code/sessions/{SessionId}/timeline'
```

- `--route <id>` renders that route's default state; `--case '{"route":"<id>","params":{…}}'`
  renders it under given params instead. Both restrict the live render to the
  routes they name; either flag alone is enough, and an id matching no route is
  an error.
- Live testing reads at most the last `15m` of each route's window and each
  workflow's occurrence (`--window 1h` widens the cap). A route renders clean
  when its query returns no rows, so **check the data lands in the window**
  before reading a pass as coverage. A required param is sampled from the
  capped window, then from the route's full window; a route with no value in
  either is reported as skipped with
  `required param has no value in the window this route renders at (supply one with --case)`,
  so pin the value with `--case`. A skip is a real signal about the data, not a
  flake.
- Run without a TTY, progress prints one line per finished frame state or
  workflow and a line every 5s for one still running. Add `--more-progress` to
  see the window each item read, its sampled params and its timings, which
  locate a slow route or one that widened its window.
- Static validation still covers the whole workspace and gates the render, so an
  unrelated broken frame stops the run. `--files <glob>` narrows both.

## URLs — where to find frames

Frames render under `/@frames/` (route `'/index/@frames/$'`; hrefs built by
`buildFrameHref` in `apps/noemata-app/src/browser/pages/frame_detail/frame_url.ts`).
Three identities, distinct on purpose — keep them straight:

- **frameId** — the _pattern_ a frame declares, with whole-segment `{Name}`
  placeholders for the dimensions it's partitioned by, e.g.
  `@opentelemetry/services/{ServiceName}`. It's the definition's identity and
  mirrors the on-disk path
  `@frames/@opentelemetry/services/{ServiceName}/index.frame.json`.
- **frameInstanceId** — a frameId with its placeholders filled in, e.g.
  `@opentelemetry/services/checkout`. One concrete instance.
- **pathname** — where that instance is viewed:
  `/@frames/@opentelemetry/services/checkout` (each segment percent-encoded; the
  `/` _between_ segments stays literal).

Placeholders are filled from **path segments**, never from query params:

| frameId (pattern)                                    | frameInstanceId                      | pathname                                      |
| ---------------------------------------------------- | ------------------------------------ | --------------------------------------------- |
| `hello-world`                                        | `hello-world`                        | `/@frames/hello-world`                        |
| `@opentelemetry/services/{ServiceName}`              | `@opentelemetry/services/checkout`   | `/@frames/@opentelemetry/services/checkout`   |
| `@opentelemetry/k8s/{K8sNamespaceName}/{K8sPodName}` | `@opentelemetry/k8s/default/api-7c9` | `/@frames/@opentelemetry/k8s/default/api-7c9` |

The home frame is the empty splat: `/@frames` resolves `@frames/index.frame.json`.
Only a whole segment is dynamic — `{ServiceName}` binds, but `trace-{Id}` is
literal. (This never collides with SQL placeholders, which carry a type:
`{Column:Type}`.)

**Query params are runtime context, not resolution.** They never select which
frame loads; they tune the view at runtime, e.g.
`/@frames/@opentelemetry/services/checkout?from=now-1h&to=now`. Path-placeholder
values _also_ land in that runtime context (so `ServiceName` can bind a
`{ServiceName:String}` placeholder in the frame's SQL) — but only the path
chooses the instance.

**In a worktree the port is shifted** — prefix these with `http://localhost:3210`,
replacing `3210` with `3210 + offset` (see next section).

## Port allocation & worktrees

Each git worktree gets a deterministic **offset in `[1, 64]`** from an FNV-1a
hash of Git's name for the worktree; the main tree's offset is `0`
(`getWorktreePortOffset` in `packages/workspace/src/worktree.ts`). The CLI
reads the worktree name once when it loads a project (`Project.worktreeName`)
and resolves a configured port with `resolveServicePort(port, basePort, portOffset)`:

```ts
return typeof port === 'number' ? port : port === 'default' ? basePort : basePort + portOffset;
```

So a **literal number is bound verbatim** (never offset); **`'auto'`** (or an
unset port) becomes `basePort + offset`. Base ports + offset:

| Service                    | Base            | Worktree port   |
| -------------------------- | --------------- | --------------- |
| noemata-app server         | `3210`          | `3210 + offset` |
| Storybook                  | `6006`          | `6006 + offset` |
| ClickHouse HTTP / native   | `8123` / `9000` | `+ offset`      |
| Collector OTLP HTTP / gRPC | `4318` / `4317` | `+ offset`      |
| Collector self-metrics     | `8888`          | `+ offset`      |
| Website (`astro dev`)      | `4321`          | `4321 + offset` |
| Keeper client / Raft       | `9181` / `9250` | `+ offset`      |

The embedded Keeper runs for an `fs.remote` project only. Its Raft base is
`9250` instead of the conventional `9234`, so no worktree's Keeper client port
lands on another worktree's Raft port. Override the website port with
`astro dev --port`.

All shipped projects set every local service port to `'auto'`
(`projects/dev-local/noemata.json`, `dev-remote`, and `dev-ws`), so all local
services shift by the worktree offset out of the box and `pnpm dev-local` runs
concurrently from multiple worktrees + the main tree without colliding.
`external` services (dev-ws's collector, the remote ClickHouse) keep their
configured ports. Every port field accepts
`'auto'`: `db.clickhouse.binary.http_port`/`native_port`,
`collect.collector.binary.http_port`/`grpc_port`, and `app.local.port` are all
typed `number | 'auto'` and resolved through `resolveServicePort`. Pin a literal
number only when you need a fixed, predictable port.

**When a port is taken:** `compose up` aborts before starting anything and prints, per
port, which service wanted it and which process holds it (command, pid, cwd),
then offers to shift every managed service by `+100` and write those literals to
`noemata.json`. From a worktree the holder is usually a stale process or another
worktree — reach for `compose stop`/`compose kill` rather than accepting the shift, since the
pinned literals it writes stop following the worktree offset.

To force a specific band regardless of the hash, pin
`NOEMATA_WORKTREE_OFFSET=<0..64>` (offsets every `'auto'` service at once), or
override just the server with `NOEMATA_API_SERVER_PORT=<n>`. Two worktrees can
rarely hash to the same offset; pin one of them with `NOEMATA_WORKTREE_OFFSET`.

A deployment's `deployment.name` in `noemata.json` selects the ClickHouse
database for its file store, coordination table, sessions table, and rollup
objects. When the config omits a name, the CLI assigns `projects/dev-ws`
`noemata_wt_<name>` in a linked worktree and `noemata_dev_ws` in the main tree
(`worktreeScopedConfig` in `apps/noemata-cli/src/project/worktree_scope.ts`).
The CLI passes that name to the generated `server.yml` and uses it for `init`,
`publish`, `fetch`, `run`, and `validate`, so the server and the CLI use the
same deployment. `projects/dev-remote` and `projects/dev-local` keep the
default name. `pnpm worktree:clean --prune` drops the databases of removed
worktrees.

If Codex Settings > Worktrees uses a non-default root, set
`NOEMATA_CODEX_WORKTREE_ROOT` to that absolute root before running
`worktree:clean`, `worktree:kill`, or `worktree:remove`. The default is
`$CODEX_HOME/worktrees` (normally `~/.codex/worktrees`).

**Finding your port:** since `'auto'` shifts per worktree, don't assume `3210`.
Read the resolved app URL off the `compose up` startup banner (`noemata compose status` reports
per-service PIDs, not URLs).

`NOEMATA_*` env vars merge into config and win over every file — e.g.
`NOEMATA_API_SERVER_PORT=4000` overrides `api.server.port`. `compose up` resolves the
server's port/hostname/scheme through that same merge (workspace config →
generated `server.yml` → `server.overrides.yml` → env), so the port it probes
for conflicts and the URL it prints follow the override. Only ports
`noemata.json` owns can shift: a server port set in `server.overrides.yml` or
the environment stays put, is kept out of the bands the shift searches, and —
when taken — makes `compose up` error out instead of shifting.

## Killing & restarting processes

```bash
pnpm cli compose stop --project=projects/dev-local   # stop THIS project's services (graceful) — the default
pnpm cli compose status --project=projects/dev-local # show which services are running
pnpm cli compose kill                                # find & stop stray detached supervisors + orphaned workers
pnpm cli compose kill --all                          # also stop top-level `compose up` sessions
```

**`compose stop` is project-scoped; `compose kill` is not.** `compose kill` scans the whole process
table **across every project and worktree** for Noemata processes — matched by
the CLI entry token and the `NOEMATA_MANAGED=1` marker every managed child
inherits — and reaps their process _trees_. From a worktree, `kill --all` will
therefore stop **other worktrees' and the main tree's** running stacks too. ⚠️
When concurrent worktrees/agents may be active, prefer `compose stop` for the worktree
you own. Reach for `compose kill` only for genuine strays — a `Ctrl-C` that left workers
behind, a port stuck "in use", or a `compose stop` that didn't fully clean up.

Detached mode (`noemata compose up --detach`) runs a supervisor per service so the stack
survives your shell closing; `compose stop`/`compose kill` reap them via PID files in
`.data/run/` and a process-group sweep. Service logs are under `.data/log/`.

**Restart loop:** `pnpm cli compose stop --project=projects/dev-local` then `pnpm dev-local`
(add `--dev` if you are editing bundled integration packs). A `.ts` change in the
CLI or an integration always needs this full restart — only pack _content_
hot-reloads.

## Pinning tabs and params headlessly

`noemata run <route> --url key=value` pins `@expr/url_state` (tabs, switchers)
and `--param k=v` pins route params (auto-sampled from live data when omitted,
with a clear refusal when nothing is sampleable). This reaches every tab/arm of
a frame without editing defaults — never flip `defaults` in pack JSON to render
non-default states.
