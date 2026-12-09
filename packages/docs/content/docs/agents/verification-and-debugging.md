---
title: 'Verification & debugging'
description: 'The debug panel, noemata validate, noemata test, noemata run, and noemata screenshot — checking that a frame or workflow does what you meant.'
---

Four tools, for four different moments: the debug panel while you're looking at a rendered frame, `noemata validate` for a fast schema/reference check as you edit, `noemata run` when you need to know what a query actually cost, and `noemata screenshot` when you need to see what it looks like.

## The debug panel

Press `⌘B` in the app to open the panel for the frame you're viewing. The panel has three tabs:

- **Inspect** — every block and expression on the page, in render order. Select one to see its resolved queries and any errors inline, without leaving the panel.
- **Performance** — a waterfall of the queries the page issued, so a slow panel is easy to spot against its neighbors.
- **Files** — the source files the page's inspectables resolve to, with a jump-to-source action.

Select a query in Inspect or Performance to open its details drawer. The header shows the owning block, source link, query status, cache outcome, and available figures. Query usage opens the plan report under `+/manage/queries`. Overview contains collapsible sections for timing, the statement against the view, a differing executed statement, resources, query context, and the block's source snippet. Timing shows each stage's share of wall time and duration in milliseconds. Resources appears when the query's compile read or skipped a database resource. It lists the rollups and stored columns read, including each rollup's grain and raw-row window ends, followed by skipped rollups and their refusal codes and reasons. Each read links to its declaration under `+/manage/resources`. Declarations runs `resource analyze` for the query's plan while the section is open. It uses the demand record captured by the panel and one execution row built from the query. The section lists enabled resources that answer the query, disabled resources that would answer it if enabled, and skipped rollups with their codes such as `grain`, `dimension`, or `measure`. Each declaration links to its resource page, where the Enabled switch appears. The section reports when the plan could not be analyzed or the capture has no demand record. The engine records a plan's demand the first time it plans that plan in an hour. After Clear, the section has no demand record until the page is reloaded. The timing, statement, resources, and declarations sections start open. Attributes shows bound parameters and captured span attributes.

The query timing bar separates elapsed time into five stages. The tooltip and span details show each stage's duration and share:

- **Client queue** — the browser waiting for one of its own permits. Zero unless the deployment sets [`db.clickhouse.max_client_connections`](../reference/project-config.md).
- **Server queue** — the relayed query waiting for one of the server's permits, capped by [`db.clickhouse.max_server_connections`](../reference/project-config.md). A long wait here says the page dispatched more queries at once than that cap allows; each query on its own may be fast.
- **Database** — time the database reports for the statement. A cache hit has no database execution time.
- **Server** — the server's own time on the request, outside the database's execution of it.
- **Client** — time spent compiling the statement, sending the request, receiving the response, and decoding the result. These stages can occur on both sides of the server request.

The panel accumulates across renders, as a browser's network panel does: a refresh or a filter change adds its queries beside the ones already there. Press Clear in the header to empty the panel and read a single interaction on its own.

This is the fastest loop for "why does this panel show nothing" or "why is this slow" while you're already looking at the frame.

## Validating a frame

[`noemata validate`](../reference/cli-commands.md#validate) checks every frame in the workspace against the schema and its own reference names — undefined scalars, unregistered block/expression types, malformed measures. Use `noemata test` to run static checks and render against the live backend:

```sh
noemata validate --changed
noemata test --changed
```

Online validation renders each frame against the live backend and resolves its view tables against the live schema, catching a scalar or table the database can't actually resolve. It also previews every workflow: each one runs through its pipeline with a capturing `emit` sink, so `@expr/emit` projects its records and reports projection errors as usual, but the OTLP collector never receives them. The summary lists failures, captured record counts, and redacted HTTP request metadata. HTTP preview reads no credentials and sends no requests. Steps that need an HTTP response remain unevaluated; this is reported separately from a validation failure. Workflow state changes remain isolated to the preview.

`noemata test` first compares each enabled `table` entry of the checkout with the database, as `noemata publish` does. It stops with the message of publication when publication would refuse an entry. It reads a table or column that the next publication adds as that publication leaves it, and prints a warning for each such table ([Testing before publication](../accelerators/database-resources.md#testing-before-publication)).

- `--changed` selects files added, edited, or deleted in the draft relative to their recorded bases, plus transitive dependents. Both commands support it; untracked files count as additions and an unchanged draft runs no checks.
- `--files <path|glob>` narrows the check to the frames a change to those files invalidates, rather than the whole workspace. In online mode (including an edit hook configured as `online`), the affected workflows dry-run too — workflows whose own file is in the changed set, and workflows whose borrowed frame is transitively affected.
- `--no-overrides` checks the frame as shipped, skipping the [overlay files](../workspace/ownership-and-git.md#customizing-without-forking).
- `--concurrency N` runs up to N frame states, workflow previews, or guide states in parallel within each phase (default 4). It only applies to online validation (the static pass is already parallel). Above 1, an escaped rxjs or `unhandledRejection` error is no longer attributed to a specific frame in the report — the engine's own error boundary still catches and attributes the common cases.

With the [Claude Code integration](../integrations/claude_code.md) installed, the `integrations.installed.claude_code.hooks.validate_frames_on_edit` hook runs validation after each edit in its configured mode (`offline` by default).

## Running a frame

Where `validate` sweeps the whole workspace for errors, [`noemata run`](../reference/cli-commands.md#run) is for working on one dashboard: it renders a single frame or page against the live backend and reports both runtime errors and what each query cost — duration, rows and bytes scanned, server time, peak memory, cache outcome — grouped under the block that issued it.

```sh
noemata run services/checkout
noemata run @opentelemetry/views/traces --sql 'SELECT ServiceName, count() AS n FROM traces GROUP BY ServiceName ORDER BY n DESC'
```

`--sql` and `--expr` run semantic SQL or a table-valued expression against the frame's view directly, with the view's `WHERE`, scalars, and timerange applied; `--page` renders an ad-hoc page against the view without writing anything to the workspace. `--param` pins a route parameter, and `--window` overrides the default time range. Every run writes a JSON report and prints its path, plus a run id you can look up in the backend's own telemetry (`SpanAttributes['noemata.run.id']`) — useful when the numbers in the report need a closer look than the summary gives.

`noemata run` disables ClickHouse's query caches. `noemata test` leaves them enabled. Use `run` to compare query timings without cache hits.

## Screenshotting a frame

```sh
noemata screenshot services/checkout --param ServiceName=checkout --window 24h
```

Renders the frame in a real browser and writes a PNG to `<project>/.data/screenshots/` by default, or to the path set by `--out`. Use the image in a pull request or issue, or give it to an agent as visual evidence. The PNG includes a Noemata banner below the frame with the mark, wordmark, and `noemata.sh`.

`run` cannot do this: layout is an input to a frame's own rendering — a plot suspends until it has a measured size — so a headless render has no chart in it. The capture waits for the frame's render stream to fall quiet, so panels are resolved rather than half-loaded.

Pass `--page <file> --keep-browser` while iterating on an ad-hoc block. The next screenshot for the same route reuses Chrome and replaces the block in the loaded document without a refresh. Omit `--keep-browser` on the final capture to close Chrome. Page content travels over CDP, so large block definitions do not become oversized render URLs.

Needs an installed Chrome, Chromium or Edge; see [`screenshot`](../reference/cli-commands.md#screenshot) for the flags and for what happens when there is none.
