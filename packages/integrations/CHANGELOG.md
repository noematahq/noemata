# @noemata/integrations

## 0.2.0

### Minor Changes

- 85021da: **Breaking:** `@clickhouse/tabs/queries.templates.json#/block/breakdown_section` now requires a surrounding `@block/context` that declares the `breakdown` state. The `@clickhouse/tabs/server.templates.json#/block/keeper_sessions` template was removed; use the Keeper tile in `#/block/kpis`.

  The `@clickhouse` page header has a **Host** filter for view tables with a `Host` scalar. The overview's **Disk free** tile shows the lowest per-host free-space ratio and names the host. The Queries and Storage sections show their charts and tables in top-level panels, with the breakdown and table-scope controls in the filter row. The Server section shows Keeper sessions in the top row. Disk free space appears in the overview and Storage sections.

- 70988b0: `@noemata/integrations@0.2.0` contains the integrations shipped inside the `noemata` CLI: `noemata`, `opentelemetry`, `otel_collector`, `clickhouse`, `hostmetrics`, `claude_code`, `codex`, and `vitest`. Install the package in a project to pin the bundled integrations to this version. It is compatible with `noemata` `0.2.x`.
- cdc7cb8: **Breaking:** The `@clickhouse` frame no longer imports `detection_changes`. Queries on `@clickhouse` that use that table must read `detections` with `IsChange`, or import `detection_changes` in an overlay. The `card_users`, `rail`, and `changes` blocks are removed from `@noemata/overview.templates.json`; pages that use those blocks must remove them.

  Every integration landing page shows the **Alerts and changes** rail. `@core/detections.templates.json#/block/frame_rail` renders rows from `#/expr/rail_events`. A badge beside the title counts alerts that fired during the selected range and alerts still firing.

  - Claude Code, Codex, Vitest, and the OTel Collector show the rail on a single row.
  - `@noemata` shows the rail in place of its Incidents rail and its What changed feed. The users card is removed, and the API success budget moves to the dependency card.
  - `@clickhouse` shows the rail and its Recommendations list. The Firing now and What changed lists are removed.
  - `@noemata/instances/{InstanceId}` links the host to its `@opentelemetry/hosts` page when `system.cpu.logical.count` is present in the selected range. The pod links to its Kubernetes page when `k8s.pod.name` is present.
  - On `@noemata/instances`, selecting a build or server row opens a drawer listing its processes. Each process links to its instance page.
