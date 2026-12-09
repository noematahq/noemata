# Frame guidelines

How to design shipped frames: entities, content, investigative flows,
interactivity, form, honesty, and performance. Distilled from the
integration-frames UX effort; the measured claims below come from its research. Every rule here
survived contact with live data.

## 1. Every surface states its question

A page, section, tab, or panel exists to answer a stated question; content
that does not serve it is cut. Write the question in the page or tab
description. The
strongest pages were designed by **investigating the data first**: measure a
candidate metric's spread before giving it a tile — a metric that cannot
move (cache hit rate pinned at ~0.9999, an accept rate ≡ 1.0) is dead
regardless of how important it sounds, and the investigation usually
surfaces the honest replacement (cache-_write_ share; time-to-first-token).

## 2. Entities, routes, sections, tabs

- **A route is where an entity's identity lives; a tab is a job done on
  that identity.** Ownership nests routes (`users/{U}/sessions/{S}`); a
  flat route stays alongside when attribution can fail (telemetry-gap rows
  must remain reachable).
- **An entity earns a page** when it has identity + facts + related
  activity + a real job to do on it. Otherwise it is a _dimension_ (a
  breakdown arm, a facet) — three enum values do not need a page.
- **Routed but unsurfaced** is a real tier: the frame exists as a
  parameterized route — deep-linkable, transcludable as a peek, reachable
  from mentions — without being a navigation destination. The frame _is_
  the peek; it earns a nav slot only when a job shows up.
- **Entity page anatomy**: facts row (kv) → one or two panels answering the
  entity's question → the related-activity list (usually sessions/requests
  that used it), rows linking onward. Compact; it doubles as the peek.
- **Navigation**: breadcrumbs go up (never author `← Back` link rows; never
  render a title heading the breadcrumb already carries), tabs move within
  a subject, links go elsewhere. An obvious use-case for the page's
  audience is a **tab**, not a link near a panel — links close to panels
  are weak navigation. A stat title can _be_ the link (`title` takes a
  block): the metric is the affordance.
- **A hub's sections are routes; a tab is one view of one subject.** Each
  section of a hub answers a different question, so each gets a URL of its
  own: declare them in the page's `routes.children`, name the landing one in
  `routes.default`, and render the strip with `@block/tabs`' `children` arm
  over the page's `@block/outlet`. A session's conversation, usage and tools
  views stay `@expr/url_state`-bound tabs, because a reader sharing one of
  them means to share the session.
- **A hub section bound to `@expr/url_state` is reachable only by clicking.**
  A `?section=` value never reaches the breadcrumbs, no frame can link to it
  by name, `noemata run` and `noemata screenshot` cannot target it, and
  `validate` renders only whichever value the binding defaults to.
- Route segments must match param columns; child frames never re-declare a
  parent segment's param.

## 3. Investigative flows

- **The health loop**: is everything OK (verdict row of paired,
  status-polarized stats) → where is it breaking down (bounded breakdowns,
  traces) → for whom (per-entity concentration table) → the example (a
  drawer with the payload, the trace, the owner peek). A health surface
  that cannot answer "for whom" is a chart wall.
- **Filters × breakdowns compose.** Quick filters (field filters, facets)
  _narrow_ everything ambiently; a breakdown switcher _groups_ one panel.
  "Who spends" is the breakdown; "what are _they_ spending on" is filter +
  breakdown. Don't build a matrix when the two controls compose.
- **Digest beats stream.** Cluster event lists (errors, failures) by their
  natural key — check first how many distinct values exist (185 failures
  collapsed to 32 error strings: digestible, not long-tail) — and make the
  drawer carry the _latest example_ with its payload, its trace, and a peek
  of its owner. A raw reverse-chronological stream is the fallback, not the
  default.
- **Peek → promote.** Row click opens a purpose-built peek (kv facts,
  content — a conversation, a waterfall — not page chrome), ending in "open
  the full page →". Never transclude a full page into a drawer; drawers may
  nest one level.
- **No dead ends**: every entity-bearing row links or peeks; every id
  column renders the entity's title (id demoted to tooltip).

## 4. Form: chart vs table

- **Chart when the question is shape, table when the question is values.**
  Donut/pie for pure share-of-whole (one measure, ≤8 slices); a leaderboard
  with share bars when rows need exact values, several measures, or
  navigation.
- Trends = lines; categorical ranking = bars; distributions =
  heatmaps/histograms. Count/rate axes anchor at zero; share scales pin to
  [0,1]; color-scale domains are deliberate (thresholds for absolute
  meaning, log/minmax + legend for open-ended counts).
- **Ratios and averages never stack and never fake a trend.** A rate that
  is a property of a category (blended $/Mtok per model) is a categorical
  bar, not a time series and never a stacked one.
- A grouped series must only contain values that occur: grouping _all_
  rows by a key and counting a filtered subset gives every key an all-zero
  series and a garbage legend — filter first, then group.
- Panel switchers live in the panel `aside`, bounded (enumerated arms +
  "None"), persisted via url state; one panel gets palette _or_ breakdown,
  not both.

## 5. Metric honesty

- **Measure the question, not the proxy.** LLM `duration_ms` is a
  _verbosity_ metric (corr 0.85–0.99 with output tokens; a 9.2× cross-model
  p95 spread collapses to 1.3× at fixed output length) — latency is TTFT,
  and throughput is output tokens/s. A span that fires on every call
  (blocked-on-user) sums to _idle time_, not friction — filter to the real
  event (human decisions), floor the durations, use the median.
- **Constants are not metrics.** A rate pinned at 0, 1, or a hair's width
  (accept rate ≡ 1.0; retry rate 0.47%) is a drawer field or nothing.
  Rare events (8 API errors/week) are **counts**, not rates.
- **Blank ≠ zero.** A missing join or telemetry gap renders `—`
  (`sumOrNullIf`), never `$0.00`. Rollups keep true zeros.
- **Window honesty.** Defaults never exceed retention, and a paired
  "vs previous period" needs the previous period to _exist inside
  retention_ — a full-retention default window compares against data the
  TTL already ate. Panels whose story needs a different window (a rhythm
  calendar, a current rate-limit block) pin their own timerange and say so.
- **Vocabulary honesty.** Check what the data actually records before
  keying on it: an events scope that logs every MCP tool as the literal
  `mcp_tool` hides per-tool failures (resolve names from spans) while still
  supporting an MCP-vs-builtin _rate_; a "session count" that counts
  process spawns is 12× the number of conversations. Where a definition is
  non-obvious, document it as close to the number as the platform allows.

## 6. Performance budget

- **A panel's column list is its cost.** Every attribute a table or chart
  reads widens the scan, so a surface asks for the fields it renders and no
  more.
- **First paint carries the skeleton; detail rides a defer.** A table's
  `from` selects identity, sort key, and filter inputs; display columns come
  from `defer` entries scoped to the rows the user can see. Defer only pays
  when the first-paint query is cheaper than the detail query — measure both.
- **Budget a page by its concurrent full-width scans** (per-query timeouts
  are hit through concurrency). One section or tab is mounted at a time, so
  splitting a long page into either is also a query budget. Pin now-anchored
  panels to narrow windows.
- **A subquery in a view `where` is unbounded until you bound it** — it rides
  every query of the view and the page's timerange does not reach inside it.
- Measure with `noemata run` (per-query figures) before and after. The
  `noemata-clickhouse` skill carries the mechanics behind all of the above — map-key
  costs, what prunes and what silently doesn't, the defer and
  retention-bounding idioms, and the measurement playbook.

## 7. Validation

- `noemata run <route>` for every route **and every url-state arm**
  (`--url`/`--param`); headless validation pins state before render, so it
  cannot catch interaction bugs — click the switchers in the app once.
- Investigate before designing: a half-day of read-only queries against
  live data (spreads, cluster counts, attribute coverage, join agreement)
  is what separates a dashboard that answers questions from one that
  renders.
