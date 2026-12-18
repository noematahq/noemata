# @noemata/integrations

## 0.3.1

### Patch Changes

- 07d3c5a: Claude Code and Codex packs: correct costs, token counts, and broken panels.

  - The Codex price table includes `gpt-6.3-astra` and the healthcare variants of `gpt-6-luna` and `gpt-6.1-terra`. Costs previously excluded responses from these models.
  - The Codex table of most expensive threads shows how many responses have no price. The new `unpriced_model` workflow records a recommendation for each model without a price.
  - The Claude Code Agents page ranks sub-agents by cost, and its token counts include cache reads and writes.
  - The Claude Code tool page draws its Calls over time chart, and Commits and PRs draws its commit bars. Top tools shows full tool names.
  - Codex chart legends show readable names.

- 37ee0de: The Trace tab of a Claude Code session page sizes its card to the whole span
  waterfall, so the page scrolls once instead of the card scrolling inside it.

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

## 0.2.1

### Patch Changes

- 169cc41: The failure-cluster drawer on the `@opentelemetry` service and operation pages failed to open for services with failed requests. Its contrast query used `{Outcome}` and `{FailurePattern}`, but the parent tables provide `ResponseStatus` and `StatusMessagePattern`. The query now uses those column names, and the **Failures** tile reads the cluster's `RequestCount`.
- 0a9982b: The Manage page shows the workflow icon on the Workflows panel and the round key icon on the Secrets panel, the same icons the Workflows and Secrets pages use.
- 41010c3: The `@opentelemetry` traces view reads both the earlier RPC attributes and those introduced in SemConv 1.40 and later. `RpcSystem` uses `rpc.system.name` before `rpc.system`. For gRPC, Connect, and Dubbo spans, `RpcService` uses `rpc.service` when present; otherwise, it uses the part of `rpc.method` before its last `/`. `RpcMethod` uses the part after that slash. Other RPC systems, including JSON-RPC, keep `rpc.method` whole because their method names may contain `/`. For gRPC spans, `GrpcStatusCode` converts names in `rpc.status_code` or `rpc.response.status_code` to numbers. `IsError`, `ResponseStatus`, and `ResponseStatusClass` use the decoded status. `PeerService` and the span table columns for method, target, and protocol status use the same RPC keys. Traces acceleration resources add disabled columns for `rpc.system.name`, `rpc.method`, `rpc.response.status_code`, and `rpc.status_code`.
- 169cc41: The workflow page `+/detections/workflows/{WorkflowName}` lists instances of the selected workflow under its owning frame. **Instances** and **Firing at range end** previously included firing instances from every workflow in the deployment. The instance page shows firing state, threshold values, and burn rates for the selected instance.

  `@core/views/workflows` adds `frame_workflow_readings`, which applies route scope to workflow gauge readings. `workflow_readings` reads the same gauges without route scope.

- 2027777: The `@opentelemetry` service Overview reads the `entry_requests` rollup when it is enabled. Its percentiles, outcomes, versions and top-operations panels share one grouping-sets statement. The statement now reads the rollup because `OperationLabel` is a row expression and the rollup stores the aggregate states used by `Transport`.

  In a four-hour demo query for `frontend`, the raw-span query used 1,087 ms of CPU. A hand-written query over the installed 1m rollup used 103 ms of CPU and decompressed 6.5 MB. The new targets are not installed on the demo, so the rollup measurement estimates their performance. A deployment with `entry_requests` enabled installs and backfills the new targets on its next publication.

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
