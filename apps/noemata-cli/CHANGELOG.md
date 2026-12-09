# noemata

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
