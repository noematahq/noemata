# noemata

## 0.3.2

### Patch Changes

- 07d3c5a: Claude Code and Codex packs: correct costs, token counts, and broken panels.

  - The Codex price table includes `gpt-6.3-astra` and the healthcare variants of `gpt-6-luna` and `gpt-6.1-terra`. Costs previously excluded responses from these models.
  - The Codex table of most expensive threads shows how many responses have no price. The new `unpriced_model` workflow records a recommendation for each model without a price.
  - The Claude Code Agents page ranks sub-agents by cost, and its token counts include cache reads and writes.
  - The Claude Code tool page draws its Calls over time chart, and Commits and PRs draws its commit bars. Top tools shows full tool names.
  - Codex chart legends show readable names.

- 37ee0de: Links on a panel with a background and border show their underline on hover or active; links elsewhere and in Markdown text keep the resting underline. `@block/kv` labels and values stay on one line. When text does not fit, it ends in an ellipsis and its full content appears in a tooltip on hover. Block values in a `row`-direction `@block/kv` are centered on their labels.
- 37ee0de: Dropdowns such as `@block/field_filter`, `@block/option`, the time range picker,
  and the time range compare menu share one look: a pointer cursor over the whole
  field, a border that darkens on hover and while open, an outlined list, and the
  same chevron.
- 37ee0de: The Trace tab of a Claude Code session page sizes its card to the whole span
  waterfall, so the page scrolls once instead of the card scrolling inside it.
- 37ee0de: A `@block/waterfall` in an auto-height panel renders only rows near the visible
  part of the page, rather than rendering every row.
- Updated dependencies [07d3c5a]
- Updated dependencies [37ee0de]
- Updated dependencies [37ee0de]
  - @noemata/integrations@0.3.1
  - @noemata/demo@0.3.2
  - @noemata/noemata-app@0.0.5
  - @noemata/integration-sdk@0.3.2
  - @noemata/clickhouse@1.0.5
  - @noemata/deployment@1.0.5
  - @noemata/noemata-api@1.0.5

## 0.3.1

### Patch Changes

- e1fbca8: The documentation home page describes Noemata and links to user guides without comparing products.
- e1fbca8: Markdown, agent messages, and the agent message box use Inter. Headings, code, blocks rendered inside Markdown, and the rest of the interface stay in Google Sans Code.
- e1fbca8: Fix the web app loading screen in Safari by compiling `using` declarations for supported browsers and defining `Symbol.dispose` and `Symbol.asyncDispose` when the browser lacks them.
  - @noemata/integration-sdk@0.3.1
  - @noemata/demo@0.3.1
  - @noemata/integrations@0.3.0
  - @noemata/noemata-app@0.0.4
  - @noemata/clickhouse@1.0.4
  - @noemata/deployment@1.0.4
  - @noemata/noemata-api@1.0.4

## 0.3.0

### Minor Changes

- c546800: Create forms under **Manage** validate fields and show command results as they arrive.

  - Secret fields select a created secret after its command succeeds. A failed command shows its error in the field, which users can submit again.
  - Text fields accept a `pattern`, including patterns derived from template parameters. A value that does not match shows an error beside the field and blocks form advancement. The GitHub connector template documents the accepted characters for `owner` and `repo`.
  - A form submit step can validate its values with `check`. The button stays disabled while the check is pending or failed. If a failed check or submit identifies a field, the form returns to that field's step and shows the error there. Other failures appear in the submit step, with an **Edit** button for each field step. Returning to the submit step runs `check` again. Create forms dry-run the command during **Review**, so invalid parameters and existing entry names block **Create**.
  - A submit step can run an expression. The button stays busy until the run settles, and the fields and step navigation stay disabled until then. After success, the form renders the optional `success` block with the output available as `run`, and keeps the button disabled. Without a `success` block, the form becomes available again. Create forms open the entry kind's list page after **Create** and show a notification naming the created entry and file.
  - `@block/redirect` navigates to a link target when it renders and can show a `success` or `error` notification. The redirect replaces the current history entry.

  The `pattern`, `check`, and `success` fields and `@block/redirect` raise `schema_version` to 18.

- 207de2e: The `@clickhouse` pack enables the `metric_log_current` inline view, which reads `system.metric_log`, and disables `metric_log`, which reads `merge('system', '^metric_log(_[0-9]+)?$')`. ClickHouse retains renamed `metric_log` tables, and `merge` reads the full `metrics` map from each table. On the demo, an observed 4-hour `server_metrics` panel used 48 ms of CPU through `metric_log_current` and 520 ms through `metric_log` across eight versions.

  The default excludes rows written before the last ClickHouse schema upgrade from server metrics views. To include those rows, enable `metric_log` and disable `metric_log_current`. The upgrade migration preserves overrides that set `enabled` on any of the three `metric_log` entries. See "Metric log default migration" in the upgrade guide.

### Patch Changes

- Updated dependencies [c546800]
- Updated dependencies [207de2e]
  - @noemata/integrations@0.3.0
  - @noemata/noemata-app@0.0.3
  - @noemata/integration-sdk@0.3.0
  - @noemata/demo@0.3.0
  - @noemata/clickhouse@1.0.3
  - @noemata/deployment@1.0.3
  - @noemata/noemata-api@1.0.3

## 0.2.1

### Patch Changes

- 41010c3: Managed collectors default to `otelcol-contrib` 0.166.0 when `collect.collector.binary.version` is unset. The minimum supported version remains 0.153.0. Collectors 0.165.0 and later create table columns with `ZSTD(3)`. When publication adopts a table created by one of these collectors, it reports a notice for each column whose codec differs from the declared `ZSTD(1)`.
- e130a25: An integration install no longer writes `.pack.json` back into a pack directory under `@frames/` that you deleted. It removes the pack's recorded manifest under `.data/packs/` instead. Before this change, a deleted pack, such as `@frames/@my_machine` after its integration was removed, came back as a lone `.pack.json`, and `noemata upgrade` and `noemata publish` then reported every file of the pack as missing.
- 96d6271: A grouping-sets query with the `{ "grouping": {} }` set label can read a matching rollup when a set key names an output alias. For example, `GROUPING(Outcome)` reads the expression `if(IsError, 'Error', 'Ok')` when the select list defines `Outcome` with that expression.
- 1f58346: Links between frames carry the source page's current time range, including a range seeded by `settings.default_timerange`. The agent view's `timerange` context includes the page's default range.
- 169cc41: With TLS and `hostname: localhost`, the server accepts connections on every resolved loopback address. On Linux hosts without a global IPv6 address, `curl` and Node may omit `::1` when resolving `localhost`. The server previously listened only on `::1`, which caused connections to `https://localhost:3210` to be refused.

  When a managed ClickHouse install fails on Linux and the system CA store is missing, the CLI reports that the `ca-certificates` package is required. The quickstart lists the package as a prerequisite.

- fe94d6e: Queries over `@clickhouse` `server_metrics` now select only the metric columns they use when `metric_log` is read through `merge(…)` or `clusterAllReplicas(…)`. Previously, the compiler left the wide selector unpruned, and ClickHouse analyzed about 2,000 metric columns. On the demo, a 4-hour `server_metrics` panel used 520 ms of CPU after the change, down from 710 ms.
- 169cc41: `noemata upgrade` can proceed while detectors are building their baseline. The plan lists their workflow refs. Applying the upgrade discards their saved initialization progress, so each detector builds its baseline again on the new build. Previously, upgrades could remain blocked for about an hour after startup, or indefinitely if the stack stopped during that period.

  `noemata init` records the current build's migrations in the deployment's first revision. The first upgrade then skips those migrations.

- a585b51: Configure Keeper coordination by default for external ClickHouse deployments with `fs.remote`. Initialize empty remote deployments with the installed packs and their managed telemetry tables so the collector can start without a separate `noemata publish`.

  Preserve stored remote revisions, including generation 0, when the deployment head is missing. Initialization reports the revision to recover instead of replacing its files from the current checkout.

  Offer only supported coding agents in the demo's telemetry prompt. Defer the demo's ClickHouse version check until the database is reachable, and include individual connection failures in warnings about version detection.

- Updated dependencies [169cc41]
- Updated dependencies [0a9982b]
- Updated dependencies [41010c3]
- Updated dependencies [169cc41]
- Updated dependencies [2027777]
  - @noemata/integrations@0.2.1
  - @noemata/noemata-app@0.0.2
  - @noemata/integration-sdk@0.2.1
  - @noemata/demo@0.2.1
  - @noemata/clickhouse@1.0.2
  - @noemata/deployment@1.0.2
  - @noemata/noemata-api@1.0.2

## 0.2.0

### Minor Changes

- 70988b0: `noemata@0.2.0` is the first release on the `latest` dist-tag: `npm install -g noemata` installs it. Earlier builds were published under `canary` only.

  - **Frames.** Dashboards and semantic-layer definitions are JSON files in a versioned workspace. A frame holds views over ClickHouse tables and a page of blocks. `noemata validate` checks them against live data, and `noemata publish` creates a deployment revision.
  - **Stack.** `noemata init` and `noemata compose up` set up and run ClickHouse, an OpenTelemetry collector, and the server, or connect to an existing ClickHouse or ClickHouse Cloud service.
  - **Packs.** The CLI ships frame packs for OpenTelemetry services, traces, logs, databases, hosts, and Kubernetes, and for the OpenTelemetry collector, ClickHouse, host metrics, Claude Code, Codex, and Vitest.
  - **Workflows.** Scheduled workflows run detectors and alerts, with state coordinated through ClickHouse.
  - **Accelerators.** Rollups, projections, and stored columns are declared in resource files and installed by publication. Queries need no change to use them. The `noemata` pack's hourly `resource_prune` workflow retires undeclared rollups and accelerators and drops them after seven days. Its instance identity needs the drop grants on those objects and `SELECT` on `system.processes`; disable the workflow with `noemata workflow disable @frames/@noemata/resources/prune.workflows.json#resource_prune` when they are unavailable.
  - **Agents.** The agent panel in the application runs your local Claude Code or Codex, and the `noemata` integration installs skills for both.
  - **Demo.** `noemata demo start` deploys the OpenTelemetry demo shop and Noemata's collectors to a local k3d cluster.
  - **Upgrades.** `noemata upgrade` migrates workspace files and deployment state from one release to the next. Patch releases need no upgrade. Below `1.0.0`, a minor release can contain breaking changes. `noemata@canary` builds have no migrations between each other.

### Patch Changes

- 1deb9a4: For `fs.remote` projects, `init` records the served version as the base of each file already held at that version. This prevents the first `noemata publish` from reporting `.settings.json` as "Differ on first run" after a setting such as `collect.schema` changes. Base recording writes no files. With `fs.remote.disk: true`, `init` materializes generation 0 for a new deployment and the served revision for an attachment.
- 5dc055b: Lost lease and claim races on the ClickHouse Keeper coordination table leave the statement span status unset and emit no ERROR log in the `@noemata/clickhouse` scope. The span and `db.client.*` metrics retain `error.type`. Other Keeper failures, such as expired sessions, remain errors.
- 861c564: Document workflow continuation behavior when a runner stops. Another instance can admit a committed continuation under the same occurrence and run ID. A slice that fails or is killed after admission is not retried; the next scheduled occurrence resumes saved progress under a new run ID.
- 21ac53a: Height-filling blocks inside `@block/lazy` now fill their grid cells. Plots on
  `+/explore/metrics` stay within their tiles, with both axes visible.
- 4e83626: On `+/explore/metrics`, the y axis of a `counter`, `rate`, or `observations`
  measure includes zero. Other measure kinds fit the axis to the data.
- 1f3f6c0: When a `@block/plot` has no authored y domain and its continuous numeric y
  domain spans only floating-point noise, the plot draws one tick, as it does
  for a constant series. This avoids long tick labels such as
  `17.442999999999998` and `17.443000000000001`.
- 21d2dcf: The `zero` option on a `@block/plot` `x` or `y` scale accepts an expression,
  such as an `@expr/case` lookup on a measure's kind.
- c7ca291: Fix a browser tab freeze that occurred when an expression suspended on its first input while its module loaded. The expression retries the input when the suspension's promise settles or its `retry$` emits. If the retry throws the same signal, the expression fails with `SuspensionStalledError` instead of retrying indefinitely. The freeze affected pages such as the Thread cost outlier instance page in `@codex`.
- Updated dependencies [85021da]
- Updated dependencies [70988b0]
- Updated dependencies [70988b0]
- Updated dependencies [70988b0]
- Updated dependencies [cdc7cb8]
  - @noemata/integrations@0.2.0
  - @noemata/demo@0.2.0
  - @noemata/integration-sdk@0.2.0
  - @noemata/noemata-app@0.0.1
  - @noemata/clickhouse@1.0.1
  - @noemata/deployment@1.0.1
  - @noemata/noemata-api@1.0.1
