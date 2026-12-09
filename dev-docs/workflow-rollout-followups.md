# Workflow rollout follow-ups

Status: **follow-up proposal; deployment scheduling defaults off.**
`workflows.enabled` controls deployment scheduling. The remaining execution,
operating-control, and planner work below is not implemented by that switch.

## Default-off policy

The nine packs configure 267 workflows: 250 enabled defaults and 17 disabled
opt-ins. There are 257 entries in detector files, including two periodic reports,
and 10 entries in report files. These per-rule settings take effect only when
the deployment sets `workflows.enabled: true` in `noemata.json`. The deployment
flag defaults to `false`; setup offers `true` and preserves a previous decline.
Sync instances never schedule, even if their deployment flag is true.

The integration install preserves user `.overrides.json` settings. Rule overrides
continue to apply when the deployment switch is enabled. Enabling the switch
activates the broad catalog, not just the proposed
18-rule conservative preset below. Disabling configuration does not erase state or run
history, and does not promise to cancel a run already executing.

Enable scheduling in `noemata.json` and restart the server:

```json
{
  "workflows": { "enabled": true }
}
```

Use `detectors.workflows.overrides.json` or
`reports.workflows.overrides.json` beside the managed file to customize
individual rules. Inspect source availability,
thresholds, and catch-up windows before enabling scheduling. A workflow without a schedule still requires manual invocation or an
explicit schedule. CLI management commands described below are proposed.

## 1. Spread initialization and catch-up work

Implemented in the cooperative-continuation stack: durable `yielded` runs,
fair re-admission between workflows, burn-rate source-batch continuations with
cumulative maintenance budgets, and silent identity initialization in configurable
time slices for `appears`, `disappears`, and `value_change`. Batch width defaults
to the inherited frame timerange and can be overridden with
`initialization.max_source_range`. Derived sources explicitly opt out with
`initialization: { "batch": false }`. Detector-owned checkpoints retain coverage,
contiguous seed progress, and the selected width across recovery.
The remaining requirements below include crash-window and emission-deduplication
acceptance, global background-work limits, deterministic staggering, source-readiness policy,
and historical replay/coalescing controls. `changes` evaluation is not chunked.

Provide a framework contract for processing a bounded part of an occurrence's
range and reporting durable progress. A candidate result is a
`processed_through` timestamp representing the exclusive upper bound of a
contiguous processed range. The final field name and storage representation
need an API review.

- Persist progress per configured workflow and state version. For a requested
  range `[start, end)`, accept only `start < processed_through <= end` after
  successful processing. Resume at that bound; reject holes and backward
  progress. Distinguish a completed empty range from a failed query.
- Define which workflow stages can process chunks. Rolling aggregates and
  baselines require overlap or carried aggregate state; splitting SQL time
  filters alone does not preserve semantics. Keep initialization separate from
  live alert evaluation so incomplete baselines do not open or resolve alerts.
- Commit progress consistently with state and emitted effects. Specify retry
  deduplication and crash recovery when those writes cannot be atomic. A
  checkpoint must not advance past uncommitted effects. Apply the same contract
  to in-process and KeeperMap storage, including stale-worker fencing.
- Bound each chunk by time, rows, or query cost. Limit concurrent initialization
  and catch-up globally and per workflow. Use deterministic staggering and fair
  scheduling so a large backfill cannot prevent current occurrences from running.
- Let a workflow declare whether every missed occurrence is required or whether
  older occurrences can be coalesced. Reports, lifecycle transitions, and
  current-state checks have different loss tolerances. Do not silently skip work.
- Expose the target range, processed range, oldest pending occurrence, queue
  time, execution time, and lag. Test first installation, simultaneous restart,
  downtime beyond retention, partial source coverage, crashes between writes,
  and lease transfer between workers.

Acceptance: a large initialization makes bounded progress across runs while
other due workflows receive service. Restart resumes from durable progress
without missing records or duplicating effects. Tests must verify the same
results as an unsplit execution for every supported chunkable stage.

## 2. Decide how to handle overrun

Separate an execution exceeding its expected budget from cancellation requested
by a user or shutdown. Aborting expensive work can discard useful progress and
repeat the same expensive prefix indefinitely.

Evaluate explicit policies before choosing defaults:

| Policy                                | Appropriate use                                                         | Required protection                                                        |
| ------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Yield after a committed chunk         | Initialization and resumable catch-up                                   | Durable progress and fair rescheduling.                                    |
| Continue within a larger hard ceiling | Work near completion whose result is still useful                       | No overlapping occurrence; report lateness and bounded resource use.       |
| Coalesce or skip stale occurrences    | Current-state checks with declared loss tolerance                       | Record skipped ranges; preserve lifecycle semantics.                       |
| Abort and fail                        | Pathological execution, hard resource ceiling, or explicit cancellation | Propagate cancellation to queries and effects; preserve recoverable state. |

Keep user-configurable pathological-duration limits meaningful. Specify whether
each budget includes admission, preparation, queries, state persistence, and
emission. A soft budget should produce a visible overrun state and select the
configured policy; a hard ceiling must terminate work. Measure queue delay and
execution duration separately so lack of worker capacity is diagnosable.

Define lateness against the occurrence's required completion time and the next
due occurrence, including configured delay. Surface workflows whose throughput
cannot keep up with their cadence even when no individual hard timeout fires.
Retries must have bounded attempts and backoff and respect the same deadline;
do not add query-specific fallback retries for intermittent transport failures.

Acceptance: slow CPU, slow database requests, unavailable workers, stuck writes,
and cooperative partial completion each produce a documented outcome. An
overrunning workflow cannot overlap itself, build an unbounded backlog, or
repeat initialization forever without a visible failure or advancing progress.

## 3. CLI workflow management

Design a `noemata workflow` management surface for installed workflows. The
manual `run` command in PR #1220 is separate from persistent scheduling controls
and is not required to ship the default-off policy.
Proposed operations:

- List and inspect workflows, resolved configuration, source requirements,
  current state, schedule, next occurrence, processed range, lag, and recent failures.
- Enable and disable selected workflows; inspect changes with a dry run.
- Set schedules, time zones, delays, catch-up policy, and execution budgets.
- Pause and resume dispatch without losing configuration or progress. Distinguish
  draining a running occurrence from cancelling it. Resume must explicitly choose
  catch-up, coalescing, or skipping when missed work exists.
- Create, list, update, and remove maintenance windows. Support absolute windows
  and recurring windows with explicit time zones and documented DST behavior.
  Distinguish suspending evaluation from suppressing delivery while state keeps
  advancing. Define how open alerts and delayed notifications behave at window end.

Persist authored changes in overlays, not installed pack files.
Decide which operational controls belong in shared runtime state and which
belong in versioned configuration. Commands must identify the target project,
workflow reference, and storage scope, validate permissions, and use versioned
updates to avoid overwriting concurrent edits. Distributed pause and maintenance
must work with KeeperMap as well as in-process storage.

Provide structured JSON output, exact and bulk selectors, preview of affected
workflows, and an audit trail. Online validation and preview must not advance
state or emit records. Test CLI operations against the scheduler, including
restart, concurrent edits, existing user overlays, and maintenance boundaries.

## 4. Execute eligible refused queries in memory

The planner coverage baseline is 10,012 observed statements: 9,834 execute in
memory and 178 are refused. Of those refusals, 167 reference database tables and
11 use only in-memory inputs. The target for the latter is **zero** for the
supported pack workload. Database-backed source queries still require ClickHouse.

Grouped `any`, `count`, `sum`, `max`, and temporal `min` support aggregate filters.
Scalar projections can compose conversions and string expressions around grouped
results. Workflow-failure projections, collector-version actions, and collector
restart aggregates execute locally. SDK-currency queries execute locally with
scoped scalar `WITH` bindings and UTC temporal interval arithmetic. Compilers
represent conditional aggregates as a base function with `filter`; the ClickHouse
dialect renders the `-If` combinator.
Window aggregates with filters remain remote.

Local interval arithmetic supports integral SECOND, MINUTE, HOUR, DAY, MONTH,
and YEAR literals over UTC timestamps. Preserve ClickHouse's signed fractional
seconds for pre-epoch dates, month-end and leap-year rules, and saturation bounds.
Non-UTC arithmetic and temporal precision changes remain remote; explicitly
normalizing a timestamp to UTC permits local interval arithmetic. The executor
uses lazy scalar evaluation and constant workspace without calendar tables or
timezone caches.

| Local-only refusal group | Observations | Work required                                                      |
| ------------------------ | -----------: | ------------------------------------------------------------------ |
| Time projection          |            2 | Support numeric DateTime64 conversion and minute bucketing.        |
| Host-capacity aggregate  |            3 | Support `argMax` over tuple values and ordering keys.              |
| Tuple-valued alert join  |            6 | Preserve tuple types and unmatched-value semantics in local joins. |

These are test observations, not counts of unique SQL shapes or a production
refusal rate. Each file declares its expected local refusal counts by reason
with `expectPlannerRefusals({...})`. Files without declarations expect none.
The teardown checks each file independently. It excludes queries that read
database tables or views.

Implement the missing planner/executor semantics instead of changing valid
detector SQL to avoid refusals. Preserve ClickHouse behavior for nulls, empty
groups, types, time zones, and aggregate/scalar boundaries. Use deterministic
fixtures for order-sensitive aggregates and document unspecified ordering.
Keep execution cancellable and bound memory and CPU for large local tables.

Acceptance: differential integration tests agree with ClickHouse, each listed
shape executes locally, and eligible workflows issue no HTTP request or external
table upload for those statements. Keep database-input refusals classified
separately. Update the enforced local-only count as each group is implemented;
do not suppress observer events or weaken the assertion.

## 5. Additional follow-ups from the implementation review

### Rollout blockers

- **Source coverage and readiness.** Distinguish no matching events from missing
  instrumentation, insufficient retention, and inaccessible sources. Evaluated
  output-row counts alone do not establish input coverage. Define a readiness
  result for each rule and show why a rule is unevaluable. Verify that incomplete
  coverage cannot resolve an existing alert or initialize a misleading baseline.
- **State and emission failures.** Define delivery guarantees when a process
  dies between emission and state publication. Preserve stable record identities
  for downstream deduplication. Add inferred crash telemetry without resuming
  the failed occurrence. Bound retained Keeper current rows for removed workflows.
- **Resource accounting.** Measure prepared-template retention while waiting for
  admission, binding cost, local intermediate-table memory, and database scan
  bytes under simultaneous workflows. The construction microbenchmark does not
  establish aggregate scheduler memory or end-to-end overhead. Attribute waiting,
  CPU execution, database requests, and persistence separately before tuning limits.
- **Catalog acceptance.** Verify positive detections, non-detections, resolution,
  expiry, identity changes, and recommendation records against expected results.
  Successful run status does not prove detection correctness. Close the remaining
  manual/disabled Kubernetes query checks and daily/weekly coverage gaps before
  recommending those candidates. Simulate long event-time histories; keep wall-clock
  tests bounded and report source-retention limitations.
- **Configuration transitions.** Test managed-pack upgrades with explicit user
  overrides, disabling during an active run, re-enabling with retained state, and
  state-version changes. Define what happens to open alerts when their rule is
  disabled or removed. Surface inactive ownership so stale open records are not
  mistaken for actively monitored conditions.

### Subsequent improvements

- **General retry policy.** Inventory transient transport and storage failures
  and define retryability at shared boundaries. Bound attempts, backoff, and total
  duration; retry mutations only with safe deduplication or conditional writes.
  Do not restore the removed query-specific fallback for an intermittent failure.
- **Delivery and maintenance integration.** Define suppression, deduplication,
  routing, and replay behavior before notifications consume emitted records.
  Preserve curated `recommendation` and `change` settings as the authored API;
  serialized attributes remain the output representation. Reports and briefs
  need ownership and sensitivity controls before external delivery.
- **Planner coverage reporting.** Track unique refused shapes as well as observed
  statement counts, split by physical versus local inputs. Keep observer overhead
  bounded and avoid high-cardinality SQL or sensitive values in metrics. Use the
  report to prevent new local-only regressions as packs expand.
- **Operator guidance.** Publish a per-rule source/readiness checklist and explain
  how to investigate the recommended faults. Keep the installed pack READMEs,
  user docs, CLI help, and shipped agent skills synchronized with each completed
  follow-up; proposed commands must not appear as available commands.

## Proposed conservative preset after rollout gates

The following is the recommended future conservative default-on set
**within an explicitly installed integration**, once its required
telemetry is confirmed and the rollout gates below pass. Until then these are
the first rules to consider when selecting a narrower catalog. This preset is
a proposal; enabling the deployment switch runs all configured enabled rules.
Installation alone must not
be treated as proof that a source stream exists.

Prefer direct evidence of loss, failed execution, or exhausted capacity with a
clear investigation path. Recommendations below select exact configured names;
they do not imply approval for every rule in a pack.

| Pack           | Recommended rules                                                                                     | Reason and prerequisite                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OTel collector | `collector_dropping_data`, `collector_queue_pressure`                                                 | Lost telemetry and sustained export queue pressure directly threaten observability. Require collector self-metrics and configured exporters.                                              |
| ClickHouse     | `disk_free`, `replica_readonly`                                                                       | Exhausted storage and a read-only replica prevent normal database operation. Require accessible system metrics and replica tables; skip replica checks for non-replicated deployments.    |
| Hosts          | `filesystem_used`, `filesystem_inodes`                                                                | Approaching a filesystem's byte or inode limit has a concrete capacity consequence. Require filesystem metrics and filtering of irrelevant mounts.                                        |
| Docker         | `container_oom`, `container_restarting`                                                               | Allocation failures and sustained restart deltas justify checking memory limits and container logs. Require Docker stats and observed counter continuity.                                 |
| Kubernetes     | `container_oom_killed`, `container_crash_looping`, `node_not_ready`, `node_pressure`, `pvc_low_space` | These report explicit failure states or storage pressure. Require cluster inventory, stable resource identity, and the corresponding state or volume metrics.                             |
| Claude Code    | `hook_blocking_errors`, `mcp_connection_failing`                                                      | Blocking hook errors and sustained connection failures prevent configured tools from working. Require the relevant hook and MCP telemetry.                                                |
| Codex          | `startup_failures`, `model_request_failures`                                                          | Failed startup or model requests prevent useful execution. Require transcript ingestion and verify emitted failures exclude recovered attempts before rollout.                            |
| Noemata        | `workflow_failing`                                                                                    | Repeated workflow failures expose broken monitoring after users enable workflows. Require retained run history; prevent the monitor from recursively treating its own output as failures. |

No general OpenTelemetry application rule or periodic report is recommended
for unconditional default-on yet. Service intent, sampling, schedules, and
notification expectations need configuration. The proposed set contains 18
rules; rules outside this table would require separate opt-in under that proposed preset.

## Plausible candidates excluded from the proposed preset

The following exclusions are recommendations for the proposed preset, even
after the runtime work is complete. They do not change the broad catalog's
current per-rule defaults. An installation should use these rules when their assumptions hold.

| Candidates                                                                                                                                                                                                                                       | Why they are not recommended as defaults                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OTel `service_error_budget`, `latency_slo_burn`                                                                                                                                                                                                  | A default numerical objective is not an agreed service SLO. Configure scope, objective, sampling assumptions, and alert ownership first.                                                                                        |
| OTel `service_error_rate`, `operation_error_rate`, `dependency_failures`, `fatal_log_records`, `log_error_rate`                                                                                                                                  | These are useful first application alerts, but error classification and expected failures vary by service. Span/log sampling and duplicate coverage can distort rates or multiply incidents. Require a service-specific review. |
| OTel `entry_latency`, `db_call_latency`, `browser_error_burst`; ClickHouse `slow_selects`; Claude Code `ttft_regression`, `context_exhaustion`                                                                                                   | Fixed latency, event-count, and context-size limits depend on workload, model, and product expectations. Configure relevant thresholds.                                                                                         |
| Noemata `ingestion_stopped_traces`, `ingestion_stopped_logs`, `ingestion_stopped_metrics`; OTel `service_went_silent`, `logging_stopped`; hosts `host_stopped_reporting`; collector `collector_gone`                                             | Missing data can mean inactivity, deliberate shutdown, collection failure, or retirement. Expected reporting schedules, inventory, and maintenance handling are required.                                                       |
| Kubernetes `pod_crash_looping`, `replicas_below_desired`, `daemonset_missing_pods`, `statefulset_mismatch`, `job_failed`, `service_endpoints_gone`                                                                                               | Pod-level crash alerts overlap container alerts; transient rollout deficits, retrying jobs, and intentionally empty services need workload policy and maintenance handling.                                                     |
| Kubernetes `failed_scheduling`, `probe_failures`, `kubernetes_warning_logs`; ClickHouse `query_error_rate`, `error_watchlist`                                                                                                                    | Warnings and failed operations include transient or caller-caused failures. Establish persistence and severity expectations before broadly enabling them.                                                                       |
| Docker `container_memory_near_limit`, `container_cpu_throttled`; hosts `cpu_busy_sustained`, `load_per_core`, `memory_pressure`, `network_errors`, `network_drops`                                                                               | High utilization and occasional drops do not by themselves establish user impact. Workload-specific headroom and persistence are required; avoid duplicating direct failure alerts.                                             |
| Hosts `filesystem_filling_up`; ClickHouse `disk_filling_up`; Kubernetes `node_disk_forecast`, `pvc_forecast`                                                                                                                                     | Forecasts need representative history and growth assumptions. Rotation, cleanup, and bursty writes can invalidate extrapolation. Prefer direct low-space checks initially.                                                      |
| ClickHouse `stuck_mutations`, `replication_lag`, `parts_per_partition`, `merge_backlog`, `long_running_query`                                                                                                                                    | Legitimate maintenance, bulk loads, and workload duration affect thresholds. These are strong operator opt-ins after inspecting local behavior.                                                                                 |
| Claude Code `tool_failure_rate`, `rate_limited`, `session_cost_outlier`, `user_cost_outlier`; Codex `command_failure_rate`, `turn_abort_rate`, `thread_cost_outlier`                                                                             | Exploratory commands, user cancellation, recovered rate limits, and unequal task costs can be expected. A cross-user or cross-tool baseline does not establish actionable failure.                                              |
| Claude Code `spend_30d_over_budget`; Codex `credit_balance_low`                                                                                                                                                                                  | Budgets and acceptable credit reserve belong to the account owner. Do not invent a financial policy.                                                                                                                            |
| Claude Code `permission_mode_bypass`; Codex `sandbox_relaxed`, `approval_policy_never`; Kubernetes `image_tag_latest`, `single_replica_deployment`, `container_no_requests`; Docker `container_no_memory_limit`, `container_pids_unlimited`      | These encode security, reliability, or resource-governance choices. Local development and trusted workloads can deliberately choose them. Require an explicit policy.                                                           |
| Kubernetes `pod_cpu_request_oversized`, `pod_memory_request_oversized`, `pod_memory_request_undersized`, `node_underutilized`, `idle_workload`, `pvc_oversized`; hosts `host_underutilized`, `uptime_over_180d`; ClickHouse `tables_without_ttl` | Capacity and retention advice needs peak demand, resilience, ownership, and maintenance context. Low utilization, long uptime, and absent TTL do not independently justify action.                                              |
| Claude Code `claude_code_outdated`; Codex `codex_outdated`; collector `collector_outdated`; OTel `sdk_outdated`                                                                                                                                  | Observing a newer version does not establish support policy, upgrade safety, or vulnerability. Require a release policy.                                                                                                        |
| OTel `new_error_signature`, `new_log_signature`, `new_service`, `new_operation`; corresponding `new_*`, version, image, and identity-change rules in other packs                                                                                 | Change records are useful context, but first observation and normal deployments can generate large baselines. Require incremental initialization and an explicit use for the resulting records.                                 |
| OTel `alert_storm`, `alert_flapping`, `correlated_alerts`; Noemata `workflow_slow`, `workflow_noisy`, `workflow_silent_stream`                                                                                                                   | These depend on an established enabled catalog and expected output/cadence. Enable after observing the chosen rules so monitoring does not produce misleading secondary alerts.                                                 |
| All report workflows, including `alert_brief`, `incident_candidate`, `daily_changes_digest`, `open_alerts_digest`, `recommendations_digest`, `weekly_service_report`, `daily_agent_cost_report`, and weekly usage/storage/rightsizing reports    | Reports need an audience, cadence, adequate retained history, and a delivery or review workflow. They add scans and records before those choices exist. Briefs additionally need a bounded context cost.                        |

Unlisted rules are also excluded from the proposed preset; inclusion in the
shipped catalog is not a conservative-default recommendation. Assess each additional candidate for source
availability, actionability, threshold portability, duplicate coverage,
initialization cost, and steady-state cost before expanding the recommended set.

## Evidence and rollout gates

The shorter acceptance run covered 2,911 runs across 230 workflows without run
failures. Nine daily/weekly schedules were checked separately with one sample
each. These results do not establish false-positive rates, production scheduler
fairness, or safe simultaneous initialization. The retuned host disappearance
and alert brief runs had p95 durations of 4,270 ms and 18,756 ms respectively;
their cadences are five and fifteen minutes. Historical replay compresses event
time and does not prove wall-clock scheduling behavior.

Use the pack READMEs for source caveats and measured cohorts, and
[the catalog plan](pack-detections-and-recommendations.md) for the acceptance
criteria. Do not require a 24-hour wall-clock run to validate this
proposal: use simulated timestamps and bounded historical windows while
preserving each rule's required source lookback.

Before offering the proposed conservative preset for general rollout:

1. Confirm source availability and actionability for that rule on representative
   installations, including low traffic, empty sources, maintenance, and counter resets.
2. Complete in-memory execution for the 43 local-only refused observations and
   retain differential correctness coverage.
3. Demonstrate bounded, fair initialization and catch-up with durable progress
   under restart and stale-writer rejection on both storage implementations.
4. Choose and test overrun policies with configurable soft budgets, hard ceilings,
   and visible lag. Verify the selected catalog can keep up under shared load.
5. Provide enable/disable, schedule, pause/resume, and maintenance controls with
   documented state and delivery behavior.
6. Re-measure the selected default set together. Keep the catalog's p95 execution
   target below 10% of cadence, and also measure queue delay, CPU, peak memory,
   database bytes, and emitted volume. A short successful run alone is insufficient.
