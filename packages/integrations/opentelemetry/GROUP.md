# OpenTelemetry integration

One integration (`opentelemetry/opentelemetry.ts`, id `opentelemetry`) ships
one frame pack, `@frames/@opentelemetry/` — the OpenTelemetry **semantic
layer and app in a single pack**:

- **`views/`** — page-less base views (`@opentelemetry/views/traces`,
  `views/logs`, `views/metrics_sum`, `views/metrics_gauge`,
  `views/metrics_histogram`, and the five-signal `views/combined`). No page
  sits beside a view, so consuming one never pulls in a dashboard — which is
  why the former `opentelemetry_core` / `opentelemetry` split is gone. Anything that emits OpenTelemetry (the Claude Code dashboard
  included) extends these via `view.tables[].from.frame`.
- **Dashboards** — one OpenTelemetry hub whose six sections are routes
  (Overview with the volume-adaptive service map, then RUM, Infrastructure,
  Volume, Databases and Reliability, each deep-linkable at
  `@opentelemetry/<section>`; each section's body lives in
  `tabs/<section>.templates.json` as named panel blocks), an entity **listing**
  per entity that has a page (`services`, `traces`, `hosts`,
  `k8s/namespaces`), and the entity routes themselves: a kind-forked
  per-service detail (backend / browser / metrics-only tab sets, in
  `services/{ServiceName}/{backend,browser}.templates.json`), entry
  operation, RUM session, trace waterfall, host, and Kubernetes namespace /
  workload / pod pages.
- **Shared templates** — `badges.templates.json` (severity / HTTP status /
  span-kind / status-code / environment / service-kind / pod-phase /
  workload-kind badges), `opentelemetry.templates.json` (the RED KPI row, the
  service / operation / DB-operation peeks, the trace-waterfall hop, the
  switchable entry-spans table) and `relations.templates.json` (query
  partials for span-event grains and cross-entity edges: `exceptions`,
  `service_call_sample`, `service_call_edges`, `service_hosts`), consumed
  cross-file by `@block/use` and `@expr/use`.

The full data reference — tables, sort keys, every view scalar, the service
map's sampling design, query guidance, and known limits — lives in
[`opentelemetry/frames/README.md`](opentelemetry/frames/README.md). That
document is the place to start before writing queries.

## Installing

The integration is **always on** (with `noemata`): the wizard installs it
whenever the project has a ClickHouse database, without offering it as a
toggle, because the semantic layer is the foundation other packs build on.
It contributes no collector config — the frames only read tables an OTel
pipeline already populates.

## Validating

- Static: `pnpm cli validate --project=projects/dev-remote` (schema +
  reference checks, no stack needed).
- Online: `pnpm cli test --project=projects/dev-remote` renders every frame against the live backend and
  collects runtime errors; `--case '{"frame":"@opentelemetry/services/{ServiceName}","params":{"ServiceName":"checkout"}}'`
  exercises parameterized frames. Note the known gap: only a frame's
  default tab renders headless — tabbed content needs the browser.
- Browser: `pnpm dev-remote` and click through the routes; run
  `pnpm cli integration watch --project=projects/dev-remote` beside it to
  reinstall on every frame edit (with `--no-external-edits` in a worktree).

The dashboards were verified against a live OTel-demo deployment (19
services, ~5 M spans/day, kubeletstats + k8scluster metrics, browser RUM):
every route and tab rendered with zero console errors and zero error panels,
the service-map interactions (hover isolation, node-click health drawer) were
exercised in the browser, and the map's sampled edge weights were measured
within 3 % of exact counts at 1/8 sampling.

## Gaps

Dashboard-scope gaps a user might expect (alerting / RBAC excluded):

- **"Show me the span's attributes as a clean table."** Map columns render
  as JSON via `@block/code`; a `@block/kvtable` would close it.
- **"Click the slow band → an example trace" (exemplars).**
  `otel_metrics_histogram` carries `Exemplars.TraceId`; wiring a heatmap
  selection to a trace lookup is achievable and high-value.
- **"Am I meeting my SLO?"** Threshold rules exist (`rule_y`); error-budget
  math and a target source are the missing pieces.
- **Log-pattern clustering & live tail** need a normalize/group pass and a
  streaming binding respectively.
- **Histogram-derived quantiles** (bucket interpolation) aren't available;
  latency percentiles come from spans instead.
