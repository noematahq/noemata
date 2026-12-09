# OpenTelemetry pack — dashboard direction

> **Status: §2 shipped except the tab count; §3–§6 open.** §1 records the
> locked decisions from the 2026-08 design review (existing-platform IA + the
> dashboard-design canon, audited against the pack). §2–§7 spec the work
> items; each is independently shippable. General authoring rules live in
> `@noemata/docs` → _Authoring Frames → Designing dashboards_ — this doc
> only carries what is specific to the `@opentelemetry` pack.

## 1. Locked decisions

- **No alert surrogates.** Noemata has no alerting yet; nothing in the pack
  may fake it. A tint or verdict requires an externally owned threshold
  (CWV thresholds, declared k8s requests/limits, HTTP semantics).
  Everything else shows level, **change, and rank** and leaves judgment to
  the reader. When alerting/SLOs land they take over these slots.
- **The context test governs every panel**: what does this value tell the
  user _here_? A raw level in an inventory row usually tells nothing —
  favor trends (spikes/dips/step changes), time-over-time comparisons, and
  ranks. No stat-tile rows repeated across pages because other pages have
  them; page anatomy is not a template to stamp.
- **No dashboard-type metadata.** Operational/analytical/forensic framing
  is guidance for authors (docs/skills), never a `settings` field or route
  annotation.
- **The hub is a landing page**, not a tab collection. Few tabs; bubble
  important _changes_ up. Inventories are welcome on the landing surface
  (services, namespaces) when their columns pass the context test; the full
  catalogs live in their listings.
- **Design for alerting's arrival, at full quality now.** Nothing ships at
  placeholder quality. The constraint is structural: when alerting/SLOs
  land they take over the judgment slots — they must not force a hub
  redesign.
- **Exploration stays on the page** (brush, switches, peeks, drawers) —
  users are not required to go through an agent for bounded questions.
- Small multiples are `fx`/`fy` plot channels or `@block/foreach` —
  `@block/facet` is a filter control, not faceting.
- **The pack is a reference implementation for agents building curated
  UIs.** More detail, not less: entity pages get the same attention as the
  hub. Panels are composed, reactive UI (context + expressions + blocks) —
  the "one panel, one viz" paradigm (Grafana, HyperDX) is rejected. The
  reference shape is the Claude Code desktop usage card: limit meters with
  reset captions, a cost strip, a breakdown table, and a ranked
  contributors list with inline bars, all re-scoped by two header
  selectors — one card, one question, five forms.

## 2. Hub → landing page — **shipped, except the tab count**

Reshape `@opentelemetry` around "what would a user want bubbled up when
they arrive":

- ✅ **Lead with change**: **What moved** opens the page — services ranked by
  the **statistical signal** behind their error-rate move (a two-proportion
  test over the request counts in both windows, in σ), not by the size of the
  delta. That is what a relative change alone cannot say: a 7.8 % move on thin,
  unevenly distributed traffic is noise, and the test knows it, which also
  removes the need for an arbitrary volume floor. Latency and traffic moves are
  columns on the same row, an error-rate strip carries the shape a single delta
  cannot (step change vs drift vs recovered spike), and every header re-sorts in
  place. Nothing is tinted — a signal says a change is real, not that it is bad;
  when alerting arrives it takes over the ranking.
- ❌ **Fleet-level paired stats were built and then removed.** A fleet request
  rate, p95 or error share mixes services with nothing to do with each other, so
  it moves with the traffic mix and answers nothing. The mechanism is worth
  recording even though the panel is gone: a `@expr/paired_query` at
  `resolution: low` runs four sub-queries (bucketed × unbucketed × two windows)
  and cost 19.5 s wall / 1.8 m DB / 82 M rows fleet-wide, against 2.5 s / 7.3 s /
  11.7 M when both windows were read once with `GROUP BY … WITH ROLLUP` and the
  stat deltas built as `Tuple(foreground, background)` in SQL. Both techniques
  are now in the `noemata-clickhouse` skill and `@noemata/docs`.
- ✅ **The service map stays prominent as a navigational primitive.**
- ✅ **The pod waffle**: the over-saturation was a **wrong denominator**, not
  a declaration problem. Usage ÷ request read 9 pods over 1.0 because a
  request is a scheduling floor; usage ÷ limit spans 0.0–0.64 fleet-wide. A
  pod counts as having a ceiling only when every one of its containers
  declares a limit (13 of 51 declare CPU limits on only some), and anything
  else takes the waffle's muted "no value" path. CPU and memory are **two
  waffles side by side on a shared scale**, off one scan that emits both
  columns — a resource dropdown hid half the answer, and on live data the two
  disagree (memory shows saturation where CPU shows none).
- ✅ **The service inventory carries levels and shape**: traffic spark, error
  strip, error rate, p95, plus namespace and environment; raw request count is
  the sort key. Time-over-time comparison lives in **What moved** rather than
  as per-row deltas, since a per-row relative change has no way to say whether
  it is noise.
- ⬜ **Fewer tabs.** Overview (the landing surface), Reliability, Volume are
  load-bearing. RUM, Database, Infrastructure earn their place only as
  probe-gated sections or hand-offs to listings — evaluate folding each
  into either the landing surface (as a bubbled-up section) or its entity
  listing. **Deliberately deferred**: the new Overview should exist first,
  so the fold is judged against it rather than against the old hub. The
  candidate shape when it is taken up: Databases becomes a listing route
  (`@opentelemetry/databases` — it is an entity index, and a tab is a
  perspective, never a bucket of entities), Infrastructure's Workloads/Pods
  inventories move to the `k8s/namespaces` listing behind a picker with its
  KPIs bubbling onto the landing surface, and RUM stays a tab (a genuine
  fleet perspective, probe-gated at zero base-scan cost).

The **default window is now 4 h**, declared once on the hub and inherited by
every route beneath it; the host and namespace pages no longer pin their own,
since a pin only earns its place when it is narrower than what it inherits.

## 3. Deploys / versions entity (separate project)

"Did the deploy change anything?" is the most underserved job in the pack.
Design, service-nested:

- **Listing** `services/{ServiceName}/deploys` — one row per
  `service.version` seen in the retention window: first/last seen,
  requests, error rate, p95, and a spark. Honesty rule up front: a version
  first seen at the window's left edge was _already running_ — it is a
  version, not a deploy event. Only a version appearing well inside the
  window marks a rollout.
- **Entity page** `services/{ServiceName}/deploys/{ServiceVersion}` — the
  comparison page. Two comparison modes, chosen by what the data shows:
  - **Concurrent versions** (canary/rollout overlap): compare by
    predicate — `ServiceVersion = X` vs the other live versions over the
    _same_ window. This is the stronger comparison (same traffic, same
    time) and the default whenever ≥2 versions overlap.
  - **Sequential versions**: pin two equal windows around the version's
    first appearance (before/after) and say so — time-based comparison is
    confounded by time-of-day, and the page states it.
  - Content in both modes: RED side by side, top operations delta (which
    operations got slower/more erroneous), new exception patterns present
    after but absent before. Comparisons only — no thresholds, no
    verdicts.
- The versions table on the service Overview links into the listing; the
  dashed version rules on latency charts link to the version's page.

## 4. Sparks and comparison columns on every listing — **shipped**

`services` set the pattern (traffic spark + error heat strip); every listing
now carries shape, and raw levels remain only where they are the sort key or
the answer:

- **`services`** and the hub inventory gain a latency spark beside p95;
  `Requests`, p50 and p99 come off (the count is the sort key, the
  percentiles are the service page's job), and namespace joins environment
  as a column.
- **`hosts`** gains CPU and memory sparks — and, more importantly, values at
  all. It read only `system.cpu.utilization` / `system.memory.utilization`,
  which the hostmetrics receiver ships **disabled**, so those columns were
  blank on any stock collector, Noemata's own included. They now coalesce the
  gauge over a derivation from the counters that are on by default
  (`1 − Δidle/Δtotal` over `system.cpu.time`; the `used` share of the latest
  `system.memory.usage` / `system.paging.usage` sample). On the demo's two
  nodes that turns two empty columns into 34 %/19 % busy and 30 %/16 % used.
  The query also gained the `MetricName IN (…)` its `…If` aggregates needed
  to prune. **Superseded:** the coalesce is gone. The listing reads declared
  measures on `@opentelemetry/views/hosts` (`CpuBusyShare`, `MemUsedShare`),
  which derive from the counters alone — the utilization gauges only ever
  arrive with a `service.name`, which host surfaces exclude.
- **`k8s/namespaces`** gains a restart trend beside the restart count — one
  restart and a crash loop share a total, not a shape.
- **The service page's Operations table** gains a latency spark and drops
  p50/p99.
- **The database inventory** gains a call spark and an error strip, and drops
  p50.

The sparks that need a per-bucket derivation (host CPU/memory, namespace
restarts) aggregate twice — a per-series delta, bucketed, then summed. Both
levels are tagged `timeseries_query` with their own `resolution`: bucketing is
per compiled level, so the outer query's resolution does not reach into a
tagged sub-query.

## 5. Saturation on backend service overviews — **shipped**

The fourth golden signal now sits on the page that needs it, in whichever form
the service's data supports — decided by two probes the page already pays for
(`saturation_probe` reads the already-materialized per-pod table;
`facts.ConsumerKind` rides the header's own scan), so an absent slot costs no
query of its own:

- **Pods with declared limits**: usage vs the limit, amber from 80 % and red at
  100 % — the one judgment a service page renders, because the operator owns
  the threshold and crossing it means throttling or an OOM kill. Under §2's
  every-container rule, and a pod without a ceiling reads "—" rather than an
  empty bar. The request is never used: it is a scheduling floor.
- **Consumer-kind services**: `kafka.consumer.records_lag_max` as a max across
  instances, with the partition count beside it so a rebalance is visible when
  lag climbs. Untinted — nothing owns a threshold for lag.
- **Both, when both apply**: a consumer that also declares pod limits has two
  saturation signals answering different questions, so the page shows both
  rather than choosing. Verified live on `fraud-detection`.
- **Neither**: no panel.

Fixed in passing: the Infrastructure tab's `Pod usage` table had a
**Filesystem** column bound to a value its query never selected, so it rendered
"—" for every pod; `k8s.pod.filesystem.usage` is now read (and the query's
`MetricName IN (…)` list narrowed to the three metrics it actually reads).

## 6. Attribute differencing ("what distinguishes these?") — **shipped**

`failure_contrast` is the partial, entered from a failure-digest row: over a
bounded sample it ranks span and resource attributes by how much more often the
cluster carries them than the rest of the traffic in scope, using the same
two-proportion test as the fleet's movers. It rides in
`failure_cluster_detail`, the drawer body both digests now share.

Two entry points, because the baseline is what makes it work: the operation
page's digest (baseline = that operation's other requests) and a **new
service-level `How it fails` digest** on the Reliability tab (baseline = every
operation the service handles), which is where route, method and target have
room to differ. Measured on `frontend`: 100 % of its 500s are `POST`, 90 % are
`/api/checkout`, against 0.3 % of everything else — while the same panel on a
single checkout cluster correctly reports that **nothing** distinguishes it,
since the demo injects those failures at random.

Three rules earn that, and the first two were found by shipping it wrong first:

- **2,000 requests a side**, sampled independently, shares computed within-side.
- **A value must appear at least twice** in the selection. A per-request
  identifier otherwise wins outright on a small cluster — 28 failures each
  carrying a distinct `app.user.id` scored 3.6 % inside against 0.05 % outside
  and filled the panel.
- **One row per attribute key**, so a near-continuous key (a content length) is
  one trait rather than twelve spellings of it; the status attributes the
  cluster is keyed on are excluded as tautological.

Not agent-only, as specced — the drawer serves users directly, and an agent can
call the same partial. The brushed-selection entry is **not** built: the
predicate has to come from brush state, and no surface hands that to a query
yet.

Prerequisite that landed with it: `ResponseStatus`, `ResponseStatusClass` and
`StatusMessagePattern` are now view scalars. The 16-name gRPC decode ladder had
been restated three times in one file; the contrast would have made it four.

## 7. Parked

- **Strategic surfaces** (week-over-week growth, capacity trends): blocked
  on >7-day rollups; design together with the measures/source-routing
  work.
- **SLOs as files + burn panels + real verdict chips**: when alerting
  lands. The slots §2 and §5 leave untinted are theirs.
- **Crosshair**: time-axis sync within a tab is believed default; verify,
  and only touch if it isn't. Cross-axis sharing: not planned.
