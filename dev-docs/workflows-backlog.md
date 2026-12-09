# Workflows and alerting — deferred work

Status: **inventory, not design.** Everything deliberately deferred across the
workflows/alerting series (#829–#861), collected so later sessions pick items
up with their context intact instead of rediscovering them. Each entry says
what it is, why it was deferred, and what would trigger picking it up. Connectors/secrets has its own handoff spec in
`dev-docs/connectors-and-secrets.md`, and the workflow execution write path in
`dev-docs/workflow-journal-write-path.md` — each owns its open list, not
repeated here. The detection surface redesign in `dev-docs/detections.md`
supersedes every entry here that is shaped around `execute: { alert }` —
the §2 vocabulary items and the scalar-threshold sugar; those entries stay
below as inventory until its PR sequence lands.

## 1. Committed next, in order

1. **Connectors/secrets implementation** — spec'd end to end in
   `dev-docs/connectors-and-secrets.md`; its PRs A (secret store) and B
   (connectors + transport) run in parallel with the detections sequence,
   PR C (the `connect` block on detections) after detections PR 6. The
   `threshold.notify` sugar this list used to carry is superseded by that
   `connect` block.
2. **The execution invariant** — workflows run and connectors deliver only
   on an instance with `workflows.enabled`. A checkout that drafts against a
   shared deployment runs `noemata compose up --edit`, which turns scheduling off for
   that run. What remains: the connector delivery capability (connectors spec
   PR B) and any future manual-run surface must check the same setting.
3. **Per-key carried-state layout** — §3's first entry: content-addressed
   `.arrow` blobs behind a manifest, so an object-store backend can serve
   state wholesale as binary files.

(The `burn_rate` alert variant shipped with the inline errors/total contract —
its deferred follow-ups are in §2. The run-semantics round — definition
`version`, parameterised frames rejected at validation, the scheduler's
change-source-driven store, and the coordinated schema upgrade — shipped.)

## 2. Alert vocabulary (`@expr/alert`)

- **`max_instances` cardinality guard.** In the rev-12 sketch (degrade
  loudly — the detector notifies about itself — instead of truncating), never
  shipped. Today an alert over an unbounded `by` grows carried state and
  event volume without complaint, and the guard must cover more than the
  machine: `alert.limit` (with `alert_admission.ts`'s worst-first ranking)
  caps **alert instances only**. The identity variants' seen set
  (`noemata.seen`) tracks every identity with no cap — bounded only by the
  `remember`/`forget` horizon — and the sightings/fill evaluations return
  one row per identity with no query-level `LIMIT`, so an unbounded
  `group_by` pays at the query, the state table, and the emit volume.
  The guard needs a cap at the tracked-set level and a pushed-down limit at
  the query level (Coralogix bounds tracked values at 50 K/window — the
  concrete prior art). Pick up when the first high-cardinality detector ships
  or a pack detector needs it.
- **Duration-based `for`/`keep_firing_for`.** Count-based consecutive
  evaluations shipped; the sketch specified durations judged against
  occurrence timestamps, which are robust to missed occurrences (a skipped
  evaluation today silently stretches the effective persistence window).
  The counters live in carried state, so the change is representational
  (store first-breach/first-clear timestamps instead of counts).
- **`no_data: hold` is unbounded.** A held instance never expires — the same
  leak `forget` closes for heartbeat, and it could take the same bound (an
  optional evaluation-count ceiling after which the instance resolves).
- **Heartbeat without `forget` keeps every instance that ever reported.**
  `forget` is optional, so a detector that omits it carries a decommissioned
  instance forever, firing at `level` on every occurrence. Either a default
  (some multiple of `grace`) or a validation warning when it is absent; the
  docs state the behaviour today, nothing bounds it.
- **Positional state keys.** Carried state lives under `alert:<index>`, so
  inserting a step ahead of an alert operator resets its state. An explicit
  `key` on the config becomes worth adding the first time this bites; the
  `execute: { alert }` form is always index 0 and immune.
- **Reminders.** `renotify` was removed with the schema rework; periodic
  reminders return as a per-item property of `connect` items (cadence is a
  channel concern: page every 4h, Slack every 30m — design reserved in the
  connectors spec §3). Until then a current-state query scans to an
  instance's latest transition.
- **`burn_rate` has no `no_data` policy.** A window with no traffic burns 0,
  so an outage severe enough to stop requests resolves the alert it should
  escalate; `threshold`'s `hold` and `heartbeat`'s `grace`/`forget` have no
  counterpart here. Decide whether zero traffic holds the last level or is
  its own condition.
- **The evaluation/state join runs in JS.** `enrichAlertEvaluation` round
  trips both tables through records and rebuilds a typed table every
  occurrence; moving the join into the transition query (two external
  relations, a full outer join on the identity) removes the copies, at the
  cost of handling all-null columns on an empty evaluation in SQL.
- **Scalar-threshold sugar.** `enter`/`leave` predicates stay canonical; a
  scalar form (`{ gt: 0.05 }`) compiling to predicates would give a UI
  threshold sliders without parsing SQL. Purely additive.
- **`@expr/emit` `{ metric }` variant.** The emit props union reserved room
  for workflow-computed series (SLO rollups are the expected first user).
- **A pack heartbeat reference detector.** None shipped; host-stopped-reporting
  on `@opentelemetry/hosts` is the natural candidate once heartbeat has real
  mileage.
- **Measures-layer SLI references for `burn_rate`.** The shipped variant
  takes an inline `from` yielding `errors`/`total`; the original design named
  a measures-layer SLI (`sli:` as an alternative to `from`). Pick up when the
  measures layer can name SLIs.
- **`burn_rate` lattice customization.** The workbook lattice (windows,
  factors, two levels) is fixed; a `levels`-style override waits for a real
  SLO the canonical lattice cannot express. A by-less form (one global SLO,
  no identity columns) would need a constant-identity synthesis.
- **A pack `burn_rate` reference detector.** None shipped — the otel pack's
  `service_error_rate` threshold stays the shipped example until a demo
  service has a settled objective worth encoding.
- **Alerts-view verification under scheduled volume.** The
  `@opentelemetry/views/alerts` README honestly marks the view unverified
  against _scheduled_ detector volume — verify once a detector is left enabled on
  the shared deployment with its scheduler running.
- **Semantic validation for alert configs.** Workflow validation is
  schema-only, so runtime-only constraints — `burn_rate` objective strictly
  inside (0, 100), `window` ≥ 1d, `by` collisions with the synthesized
  vocabulary, heartbeat's `forget > grace` — pass `validateAll`, get
  dispatched, and fail once per occurrence forever, visible only in logs. A
  per-definition semantic pass (running `burnRateLattice` and the variant
  cross-field checks) would catch them at author time and gate dispatch.
- **Undersampling guard for `burn_rate`.** Nothing warns when
  `schedule.every` exceeds the fastest short window (70 s at `window: 7d`):
  spikes between occurrences are invisible to pair 1. A validation warning —
  cadence at or under the shortest window — is the cheap version.
- **Slow-window caching for `burn_rate`.** Every occurrence recomputes all
  windows; measured on the shared deployment (~30M spans), the full-window
  budget query is ~90% of rows read (750 ms at 7d, 1.4 s at 30d, vs 20–35 ms
  for the short windows) and its value moves negligibly between occurrences.
  Reusing the long-window results across occurrences (or a coarser refresh
  cadence for them) is the optimization to reach for when a burn detector
  meets a large table or a tight cadence.

## 3. Workflow state

- **Per-key carried-state layout.** Replace whole-state JSON and base64-encoded
  Arrow with a manifest of independently addressable keys. Preserve one atomic
  current-pointer publication and retention after use. Measure selected-key reads,
  deduplication, and the round trips introduced by manifest resolution.
- **Authored key deletion** — explicit D15 deferral. `@expr/set_step_state`
  stagings delete keys with `{ remove: {} }`, recorded in the checkpoint's
  `removed` list. Authored keys carry forward forever; only the carried
  state's idle retention clears an idle workflow's state. An authored delete
  step reuses `removed`. A saved continuation can then hold `removed`, so the
  step requires raising `oldest_served_schema_version`.
- **Content-hash dedupe for carried state.** Successful occurrences write an
  immutable state payload even when bytes are unchanged. Evaluate reuse with
  retention-after-use semantics so active state cannot expire unexpectedly.
- **Consuming a named context/state as a flow.** `@expr/get_context` has no
  operator form, so a mid-pipeline step cannot re-enter a named value as its
  input table — the vocabulary gap noted in the #853 round.

## 4. Executor and scheduler platform

- **Worker-thread pool (D4).** The design uses a slim worker bundle, a
  `DBEngine` proxy over `MessagePort` with Arrow transferables, and
  `resourceLimits` caps. Only the in-process backend exists. It provides no
  crash isolation or memory caps; a step that exhausts the server heap can
  terminate the server.
  `WorkflowExecutorPool` requests contain the compiled frame view
  (`view.compilation`) and loaded template documents (`contextDocuments`). A
  worker backend must serialize these objects before sending them. Worker
  telemetry granularity remains open; a worker must return sub-spans over the
  port. Step execution and OTLP conversion need separate workers.
  `workflow_event_emitter.ts` currently converts and transports OTLP JSON
  in-process. A worker for the heavy transport (worker thread, gRPC, and
  protobuf; see `detections.md` §"after the sequence") keeps large record
  batches from blocking the scheduler's event loop. The two workers can be
  implemented independently.
- **Multi-tenant scheduling.** The server builds one scheduler for the
  `default` tenant; multi-tenant deployments schedule nothing, and
  `clickhouse_keeper` coordination falls back to machine-local SQLite under
  multi-tenancy. Before it ships: coordination claim/lease keys
  (`wf-occ:<ref>:<ms>`, `wf-run:<runId>`) and the deterministic
  `scheduledRunId` scheme need a tenant scope, or tenants sharing a
  coordination backend collide on identically-named workflows. Current-state payload storage are already per-tenant (each tenant's own working
  directory).
- **Long-running effects.** An hours-long effect (an agent session) must not
  hold a step open: start-then-park — the effect starts the work,
  checkpoints a reference immediately, and completion is observed by a
  scheduler re-arm. Define explicit long-running task state independently of
  workflow execution; failed occurrences are not resumed.
- **Dispatch storms across instances.** Every instance polls every 5 s and
  reads, in one `bulk` per tick (a ClickHouse SELECT under `fs.remote`), the
  schedule cursor of every workflow whose next occurrence can be due, so reads
  scale as instances × due ticks. Each interval
  workflow falls due at its occurrence plus a phase hashed from its ref
  (`schedulePhase`, at most 15 minutes), so a cadence's workflows spread over
  the interval. Every instance offers the same due set to its dispatcher, which
  pulls into its free capacity, earliest due first, under one lease per
  stateful workflow (or per run for a stateless one): instances collide only
  on the head of the list, and a lost lease costs one call. DB concurrency is
  still bounded only by `max_concurrent_runs` × instances. Follow-ups by
  payoff: per-instance tick jitter so the heads collide less; a cluster-wide
  run budget held through the coordinator instead of the per-instance cap. (The
  per-tick tree re-glob is gone: the store is invalidated by a change source
  — one `find` per 5 s poll under the file store — so a quiet tick reads
  only the schedule cursors.) The dispatcher and the journal's write path are
  specified in `dev-docs/workflow-journal-write-path.md`.
- **Manual runs** (removed). `POST /internal/workflows/run` and `noemata
workflow run` chained state with scheduled runs — seeded from the carried
  state, published over it, exported events — with no lease against the scheduler and a
  15-minute window the schedule never uses, so two overlapping runs lost
  each other's transitions. Return as its own piece: dry-run by default
  (seed, compute, report, advance nothing, export nothing), `--commit`
  taking a per-workflow mutex and the schedule's current window, and G1
  `params` for runs under parameterised frames. Manual backfill (an
  operator-requested occurrence range) rides with it — see the TODO on
  `dueOccurrences`.
- **Schema-upgrade readiness.** The upgrade is coordinated (one instance
  applies, the rest wait before scheduling; an older binary leaves
  scheduling off with a log line), but the server exposes no readiness
  endpoint to report `upgrading`/`outdated` on — add one when a deployment
  needs a probe rather than a log.
- **Schema upgrades run for the default tenant only.**
  `upgradeFileStoreSchema` runs inside the scheduler factory, as the database
  instance identity, so no tenant but `default` applies it. The other tenants
  reach the lazy table creation through the browser's working-directory
  route, which builds the store without `areas`, so their tables carry the
  default TTLs and a retention config change never lands. Shape: run the
  upgrade per tenant as the instance identity, independent of scheduling, and
  resolve `areas` in every `fileStore()` caller rather than only the
  scheduler's.
- **Manual/API run inputs.** Scheduled workflows resolve typed template
  parameters before admission. Manual/API invocation still needs its own
  parameter contract, explicit frame-route binding, and dry-run/commit behavior.
- **G2 — concurrency policy knob.** Skip-if-running is the only behavior; a
  per-workflow policy (queue, replace) waits for a real need.
- **G3 — general per-effect retry.** The connector delivery capability
  ships per-connector retry; a general effect retry policy (Temporal-style)
  requires explicit delivery and idempotency contracts.
- **Effect-on-empty-input override.** Skip-on-empty is pinned; the opt-out
  (run the effect even for zero rows) was deferred until something needs it.
- **State size policy.** Bound current-state payload size and peak decoding memory.
- **Run-history surfaces.** Build UI/API queries over run telemetry. Show consecutive
  failures, ingestion gaps, and inferred crashes without introducing execution
  journal scans or blocking exports.
- **D8 later stages.** Definition state today is the published layer (the
  file store under `fs.remote`, disk under `fs.local`) +
  validation gate + `enabled`; explicit deploy pinning is next, and
  published-only definitions arrive with deployment revisions, where the
  scheduler reads the head revision rather than the `shared` namespace
  (`deployment-publication.md`).
- **Per-workflow `run_as`.** Declared identity resolved against stored
  credentials — never inferred from who committed. The connectors secret
  store is the natural credential home; design after it ships.
- **Maybe-never**: an `every: { cron }` variant and deadline-bounded
  catch-up. No demand yet; the calendar cadences cover the known cases.
  `catch_up: skip` was removed: it planned the same run as `latest`, and a
  variant that suppresses the post-downtime evaluation entirely has no demand
  either.

## 5. Overlays and packs

- **Pack-installer extension allowlist** must learn `.connectors.json` when
  connectors ship (recorded in the connectors spec; noted here because the
  seam lives in `install_frame_packs.ts`).

## 6. Deliberately shelved — decisions, not debt

- **`@act/*`** — never (D2); effects stay `@expr/*` in the effect tier. The
  `fragmentKind()` seam exists if this is ever revisited.
- **Dedicated `noemata_alert_*` tables and `@expr/insert`** — dropped in
  favor of the OTLP event stream (owned tables would split native alerts
  from bring-your-own detections); `@expr/insert` stays reserved as the
  mutations-tier primitive.
- **Budget-consumed SLO variant** — expressible as a plain `threshold` detector;
  out unless demand shows.
- **Per-alert action fan-out** (Kibana-style) — grouping is structural: a
  `connect` item receives the detection's output rows as one table, and
  routing is its `where`.

## 7. Adjacent, tracked elsewhere

- **`fs.remote` change stream** still returns 501 for the browser. The SSE
  stream in `dev-docs/deployment-publication.md` announces head and draft
  changes and gives pure-remote deployments live frame reloads.
- Rolled out on 2026-09-12 alongside `<keeper_map_path_prefix>` and the
  CH 26.7 → 26.8 image bump, via `kubectl apply -n otel-demo -f
apps/dev-cli/src/deploy/clickhouse-otel-collector.yml`. The Keeper log now
  observes `snapshot_distance` / `reserved_log_items` / `snapshots_to_keep`
  (#871).
- Open task chips: the checkpoint internal-columns policy (§2), a watcher
  ignore list, `StaleContentError` hashes over HTTP, a gantry `.env` test.
