# Identity detector selection

Use `appears` for the first observation of an identity within its retention horizon,
`disappears` for an identity absent past its grace period, `value_change` for the
latest exact value of a stable identity, and `changes` for statistical changes in
a numeric series. Initialization of identity detectors establishes a silent baseline.

## Pack decisions

The shipped identity rules occupy nine workflow template files. Their source
relations, grouping keys, and state semantics determine the choices below.

| Pack               | Rules                                                         | Detector and reason                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosts              | `host_resized`, `os_version_changed`                          | `value_change`: compare capacity tuples and OS versions per host, including reversions.                                                                                                            |
| Kubernetes         | `hpa_bounds_changed`                                          | `value_change`: compare min/max tuples per namespace/HPA. Missing bounds are excluded.                                                                                                             |
| ClickHouse         | `schema_changed`, `replica_count_changed`, `settings_changed` | `value_change`: compare current inventory values per table or server. Settings include a fingerprint for all defaults.                                                                             |
| Noemata            | `server_version_changed`                                      | `appears`: a version first observed across server processes; versions can coexist.                                                                                                                 |
| Docker             | `image_changed`                                               | `appears`: container names can repeat across hosts; the source does not establish one image per globally unique deployment.                                                                        |
| Collector          | `collector_version_changed`                                   | `appears`: the instance label is a workspace label, not a process identifier. Multiple processes can report different versions for the same host/workspace.                                        |
| Kubernetes         | `image_changed`                                               | `appears`: old and new pod images can coexist within one workload/container during rollout.                                                                                                        |
| ClickHouse         | `server_revision_changed`                                     | `appears`: query-log revision sightings do not establish a stable server identity.                                                                                                                 |
| Hosts / ClickHouse | `host_rebooted`, `server_restarted`                           | `appears`: a derived boot-time identity represents a restart event. Rounding uptime-derived timestamps is an approximation; exact adjacent-value comparison would interpret jitter as transitions. |
| Kubernetes         | `pod_evicted`, `workload_scaled`                              | `appears`: deduplicate observed events by their authored subject/detail identities.                                                                                                                |
| Codex              | `sandbox_relaxed`, `approval_policy_never`                    | `appears`: filtered unsafe-state sightings. Exact comparison after filtering would omit transitions through safe states.                                                                           |
| Claude Code        | `permission_mode_bypass`                                      | `appears`: deduplicate explicit permission-transition events per user/session.                                                                                                                     |
| OpenTelemetry      | `error_signature_regression`                                  | `appears`: deduplicate a derived recurrence sighting. Its explicit 30-day query window and relative-time conditions require whole-window evaluation.                                               |
| All packs          | Remaining `new_*`, mount appearances, and ClickHouse warnings | `appears`: identities may coexist; no single previous value is implied.                                                                                                                            |
| All packs          | All `disappears` rules                                        | `disappears`: stream/subject absence, including current table inventory.                                                                                                                           |

All seven migrated workflows use state generation 2. A new generation seeds
silently; carried sighting state does not supply an exact previous value.

## Source constraints

- Current ClickHouse inventories represent the queried server, not a historical
  inventory or a cluster-wide snapshot. Stamp them with the occurrence end in
  millisecond precision. Snapshot replay cannot reconstruct past inventory.
- Host capacity joins CPU and memory observations and sums the latest memory
  states. Require positive capacities. Incomplete scrapes or multiple emitters
  sharing a host identity can still distort the derived total; this rule does
  not certify scrape completeness.
- HPA bounds require both metrics. Independently timed samples do not establish
  that both bounds changed atomically.
- Caller relationships join parent and child spans. A split between those spans
  can omit a relationship. Whole-window evaluation is required.
- Initialization defaults to the inherited frame timerange. Current ClickHouse
  inventories (`new_table`, `table_dropped`, `schema_changed`,
  `replica_count_changed`, `settings_changed`, `server_warnings`), host capacity,
  HPA bounds, caller joins, and error-signature recurrence explicitly set
  `initialization: { "batch": false }`. SQL inspection cannot establish this
  author contract. Row-local identities and OS observations keep default batching.

## Validation

`pack_value_change.integration.test.ts` executes the six migrated exact-value
templates against controlled source relations and verifies baseline, change, and
reversion. This test validates SQL and state behavior; it does not establish
scrape completeness or production data coverage.
