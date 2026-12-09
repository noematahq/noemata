# @noemata/gantry

Stand up **Noemata** in production behind HTTP/2 against an existing ClickHouse, serving the real
`@opentelemetry` frame pack, then **performance-test it** with Lighthouse plus per-run ClickHouse cost.

gantry exists to compare observability products under identical conditions. Today it stands up one;
ClickStack/HyperDX and Grafana are meant to slot in beside it (see [Adding a product](#adding-a-product)).

## Prerequisites

- **A ClickHouse holding OTel data** — set `clickhouse.external.hosts`.
- **mkcert** — `up` runs the idempotent `mkcert -install` so the root CA is OS-trusted. Each product
  issues its own certificate (Noemata's CLI generates one for `app.local.tls: 'mkcert'`); a trusted CA is
  what lets a client load the dashboard over h2 without disabling certificate checks.
- **Chrome** — Lighthouse drives a fresh headless instance per run.
- **A Noemata prod bundle** — `up` builds one for you when it is missing or older than the sources, so
  you do not have to remember to rebuild after changing branches.

## CLI

Four commands, each taking `--config <path>` / `-c <path>` (default `gantry.json`):

```
gantry up       # start the configured products behind h2 and install their frame packs
gantry status   # show whether each product is up and reachable
gantry bench    # run the Lighthouse + ClickHouse-cost benchmark against the running products
gantry down     # stop everything
```

Run them via the package scripts — use `run`, because `pnpm up` is pnpm's own update command:

```sh
pnpm --filter @noemata/gantry run up
```

…or directly, which also makes passing a non-default config straightforward:

```sh
node apps/gantry/src/main.ts up -c apps/gantry/gantry.json
```

`up` writes each product's resolved origin to `.gantry/state.json`.

## Config

`gantry.json` (copy [`gantry.example.json`](gantry.example.json) to start).

| field                 | meaning                                                       |
| --------------------- | ------------------------------------------------------------- |
| `products`            | which products to stand up                                    |
| `clickhouse.external` | `hosts` (HTTP), `native_port?`, `authentication?`, `database` |
| `ports` / `origins`   | per-product port / origin overrides                           |

The ClickHouse password, when `authentication: 'password'`, comes from `NOEMATA_CH_PASSWORD` — never the
config file.

The ClickHouse password, when `authentication: 'password'`, comes from `NOEMATA_CH_PASSWORD` — never the
config file.

## The project gantry generates

`up` writes a throwaway Noemata project under `.gantry/noemata/project`, installs its integrations, and
starts it with its own CLI:

```
noemata integration reinstall --project <dir> --no-external-edits --no-skills --no-validate
noemata compose up --project <dir> --prod --detach --yes --no-open --only server
```

- **`fs: local`** — frames are served from disk. No ClickHouse file store.
- **No `collect` block** — `integrations.installed` is an allowlist and `noemata` / `opentelemetry`
  are the required integrations, so the install writes exactly those two frame packs and the project
  configures no collector.
- **`--no-external-edits`** keeps every write inside the project directory, so the install cannot touch
  `~/.claude/settings.json` or the repo-root Claude settings. (With no collector configured the install
  produces no out-of-project edits at all; the flag states the intent.)
- **No login.** The project's server does not require sign-in. Clients can load the dashboard directly.

Before starting the server, `up` compares the build under `apps/noemata-app/.build/` against every watched
source tree and rebuilds when the build is missing or older. Measuring a stale bundle is worse than not
measuring — the numbers look valid — so a stale verdict rebuilds rather than failing, and the fresh build is
then trusted without re-checking. mtimes move for innocent reasons (a rebase rewrites them), so the cost of a
false positive is one build, not a blocked run. Generated `tsconfig*.json` files are excluded: `pnpm install`
rewrites them, including copies nested inside `src`.

`noemata_project.ts` mirrors the CLI's own `ProjectConfig` by hand — the CLI's workspace link resolves to
its publish directory, so its source types aren't importable. `noemata_project.integration.test.ts` runs
the real `noemata integration reinstall` over the generated config to catch drift. Note that the enforced pre-push
gate only runs the ClickHouse integration project, so that test is a manual
`pnpm test:integration apps/gantry`.

## Methodology

For every (product × target × range) cell, `bench` runs `warmups` discarded loads then `runs` measured loads.
Before **each** load it optionally drops ClickHouse caches, then:

1. **Lighthouse** navigation audit in a fresh headless Chrome — **desktop** form factor, **wifi** network
   (40 ms / 10 Mbps), configurable **CPU throttle** (default 4×). No `--ignore-certificate-errors`, so a
   successful h2 load proves the mkcert cert is genuinely trusted.
2. **ClickHouse cost** for the load's window from `system.query_log`.

Run **one cell at a time on a quiet machine** — concurrent measurement contaminates CPU and timings.

### Cold runs need a writable ClickHouse

`clear_cache` issues `SYSTEM DROP … CACHE` and `collect_ch_cost` issues `SYSTEM FLUSH LOGS`. Both are writes,
and `system.query_log` on a shared server also carries other tenants' queries. Against a shared, read-only
ClickHouse set both to `false` and read the numbers as warm.

`clear_cache_scope: all` drops the query + mark + uncompressed + compiled-expression caches — a true cold run,
but the mark/uncompressed drops evict every tenant's hot data, so use it only on a **dedicated** ClickHouse.
`query` drops only the query-result cache: benign on a shared server, but the data-path caches stay warm, so
it is not disk-cold.

### The service map is volume-adaptive

The `@opentelemetry` hub's service map samples by volume:

```sql
SampleMod = greatest(1, pow(2, ceil(log2(count() / 1000000.0))))
```

A step function on the window's span count — 1 below a million spans, then 2, 4. The same config benched
later against a grown dataset can cross a tier and change both plan and cost, which reads as a regression
that isn't one. Keep windows frozen, and treat a cost jump as a possible tier change until checked.

## Collected stats

Per cell, medianed across runs and emitted as `gantry.bench.cell` OTel spans (so the bench is itself
observable in ClickHouse):

- **Web vitals** — performance score, FCP, **LCP** with dispersion (min / p95 / max / MAD / n), SpeedIndex,
  TTI, TBT, CLS.
- **Network** — total requests, transferred bytes, the count of product→ClickHouse query requests, and
  `allH2` (the document **and** the CH query requests over h2). Per-request detail (resource type, size,
  protocol) stays in the per-run Lighthouse JSON under `.gantry/bench/`.
- **ClickHouse cost**, split by what each query touched (`query_log.tables`):
  - **dashboard** — queries reading the OTel data tables (`otel_*`).
  - **other** — everything else: working-directory queries, schema and catalog introspection, system tables.

  The split is accurate on a **dedicated** ClickHouse; on a shared one, other tenants' queries fall in the
  window too.

Full per-run Lighthouse reports (HTML + JSON) are written under `.gantry/bench/`.

## Adding a product

Three edits, each enforced by the compiler:

1. Add the id to `GantryProduct` in [`src/config/gantry_config.ts`](src/config/gantry_config.ts).
   `GantryPorts` and `GantryOrigins` are keyed off `GantryProduct`, so their schemas stop type-checking
   until they carry the new id too.
2. Implement `Product` — `up` / `down` / `status` / `queryPathRegex` / `preferredPort` — under
   `src/products/<name>/`, and register it in [`src/products/registry.ts`](src/products/registry.ts)
   (`PRODUCTS` is an exhaustive `Record`, so this fails to build until it's there).
3. Give every `Scenario` a resolver for the new product — the interface requires one, so the compiler
   lists them for you.
