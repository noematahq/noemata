# CEL + Arrow compute architecture (aggregation → windows → ML)

> **Status: design, not yet implemented.** This document describes the target
> architecture and prior-art research behind it. Only the
> [Foundation](#8-foundation--the-first-increment) is scoped for a first build.
> The remaining sections guide future work and identify dependencies between
> increments.

## 1. Context & goals

`@expr/cel` ([`packages/frames/src/shared/blocks/nodes/expressions/cel`](../../../../packages/frames/src/shared/blocks/nodes/expressions/cel)) evaluates one row at a time: each operator and stdlib
function maps one row's cells to one cell. We plan to extend CEL into a general
columnar compute layer that:

1. expresses **aggregations** (`cost / sum(cost)`), **windows**
   (`sum(cost).over(service)`, rate, cumulative), and eventually **ML-like ops**
   (anomaly / change-point, **log categorization**, embeddings);
2. borrows a **consistent, proven architecture** rather than inventing one;
3. can **push the same definition down to SQL** (ClickHouse/Doris/DuckDB) **or**
   run it **client-side / in a Web Worker** over Arrow with **(near-)zero-copy**;
4. stays a **semantic layer** (Frames), not just a query tool.

**The consistency anchor: the uwdata/IDL lineage.** We already use **flechette**
(uwdata's lightweight Arrow). Its siblings solve our exact problems and are worth
aligning with: **Mosaic** (coordinator + worker + Arrow), **Arquero**
(compile-an-expression-sublanguage-to-functions — what `compileCEL` already does),
**Vega** (declarative window/aggregate transforms). Polars, Ibis, DataFusion,
Velox, Substrait, and scikit-learn fill in the rigor.

**The most important finding from grounding this in our codebase:** the dual
lowering in §4 is **not greenfield** — the query layer already does it (one
`QueryNode`/plan IR → `renderQueryNode` for SQL _or_ `executeInMemoryPlan` for
Arrow). The work is to _converge CEL onto that IR_, not to build a new one.

---

## 2. The core taxonomy — four column-operation primitives

Every operation we care about is one of **four** kinds. The field (Polars, Ibis,
Arquero, Vega, dplyr, SQL) has converged on the first three; ML adds the fourth.
Two questions discriminate them: **(a)** does it carry _detached, reusable,
serializable_ learned state? **(b)** does it have a _separate per-row apply phase_
distinct from the learn pass?

| Primitive                            | Shape                                                             | Order-sensitive | Detached state                    | Separate apply | Lifecycle                                                      |
| ------------------------------------ | ----------------------------------------------------------------- | --------------- | --------------------------------- | -------------- | -------------------------------------------------------------- |
| **Row-wise transform**               | row → row                                                         | no              | no                                | —              | `map(batch)`                                                   |
| **Reduction** (mergeable aggregator) | set → scalar **or sketch**                                        | no              | state = sketch, but **no apply**  | no             | `init / step / merge / finalize`                               |
| **Window function**                  | ordered, framed rows → one-per-row                                | **yes**         | no (model == the data's order)    | fused          | `over(partition, order, frame)`                                |
| **Estimator / transformer**          | `fit`: set/stream → **model**; `transform`: row/batch → row/batch | optional        | **yes — explicit & serializable** | **yes**        | `fit` / `partialFit` / `transform` (+ `freeze`, `save`/`load`) |

**The unifying idea (everyone does this): context determines meaning.** The same
op `sum` is a **reduction** bare (`sum(cost)`) and a **window function** under
`.over()` (`sum(cost).over(g)`) — one namespace, dispatched by where it appears.
We do **not** need two function sets.

### Where each feature lands

| Feature                                   | Primitive                                                           | Why                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `cost / sum(cost)`                        | **Reduction** (global), broadcast                                   | set→scalar, order-free                                                                                |
| `cost / sum(cost).over(service)`          | **Reduction** under a window (Vega _joinaggregate_)                 | per-group scalar, broadcast within group                                                              |
| rate, cumulative, lead/lag, moving-avg    | **Window function**                                                 | ordered (`_ts`), framed, one value per row                                                            |
| **histogram**                             | **Reduction** w/ `List`/`Struct` output **or** mergeable **sketch** | object-valued fold; high-cardinality binning belongs server-side                                      |
| t-digest / HLL / count-min                | **Reduction** (mergeable state)                                     | single-pass, order-free, **no apply** — a _monoid_, not a model                                       |
| **offline change-point** (PELT/CUSUM)     | **Window function** (unbounded frame)                               | needs whole ordered series; model == this series' segmentation                                        |
| **online anomaly/drift** (HST/ADWIN)      | **Estimator** (online)                                              | detached incremental state; per-row score; freezable                                                  |
| **log categorization** (Drain3)           | **Estimator** (online)                                              | detached serializable template tree; `add_log_message`=partialFit+transform, `match`=frozen transform |
| **embeddings** (transformers.js/ONNX-Web) | **Estimator**, externally-trained (`fit`=null)                      | state = pretrained weights, loaded once; transform-only per batch                                     |

**Two non-obvious calls** (state them so we don't drift): **sketches stay
reductions** (don't promote them to "models" just because the state looks
model-ish — they're order-free monoids with no apply phase), and **offline
change-point is a window function, online is an estimator** — same problem, split
purely by online-vs-offline + state reuse.

**Litmus test for "is it an estimator?"** _Can the learned thing be serialized,
shipped to another worker/host, and applied to rows it never saw at fit time?_
Yes → estimator. No (the "model" is inseparable from the data) → reduction or
window function.

> **Log categorization** is an online **estimator**. ClickHouse/ClickStack uses
> Drain3 for log clustering. A log-clustering implementation could use both a
> client-side estimator and SQL push-down. Log categorization will test the
> dual-lowering IR (§4).

---

## 3. Surface design — `.over()`, frames & output shape

Borrowed shape: **Ibis ergonomics + Arquero/Vega frame literal + SQL as the
growth target**, with conscious divergence on defaults.

```
expr.over(keys)                                          // partition only → whole-partition frame
expr.over(keys, { orderBy })                             // + ordering → default ROWS unbounded-preceding..current
expr.over(keys, { orderBy, frame })                      // explicit frame
expr.over({ distinctBy })                                // dedup by a grain key before folding (fan-out fix)
expr.over({ partitionBy, orderBy, frame, distinctBy })   // full object form
```

**Frame = discriminated union** (fixes Arquero's untagged-array wart), offsets
with `null` = unbounded (Arquero/Vega), bounds signed (negative = preceding):

```ts
type Bound = number | { duration: string } | null; // null=UNBOUNDED, 0=CURRENT, <0 preceding
type Frame =
  | { rows: { start: Bound; end: Bound }; exclude?: Exclude } // physical (integer offsets)
  | { range: { start: Bound; end: Bound }; exclude?: Exclude } // value/time on the single orderBy key
  | { groups: { start: Bound; end: Bound }; exclude?: Exclude }; // peer-group count
type Exclude = 'currentRow' | 'group' | 'ties' | 'noOthers'; // default 'noOthers'
```

Named presets (dplyr/PRQL/Ibis all ship these): `cumulative()`, `trailing(n)`,
`centered(n)`, `trailingTime('7d')` → a `range` frame on `_ts`.

**Decisions / pitfalls to encode:**

- **Defaults chosen consciously:** no `orderBy` ⇒ whole partition; `orderBy` but
  no frame ⇒ **`ROWS unbounded-preceding..current`** (a true running total) —
  _deliberately diverging from SQL's surprising `RANGE`-with-peers default_.
- **Reject order-sensitive ops without `orderBy`** at compile time (Polars allows
  it and is nondeterministic — we won't).
- **`range`/time frames need exactly one comparable `orderBy` key** — validate.
- **Retractable accumulators** (`init/step/remove?/value`, à la Arquero's `rem` /
  Polars retract) so sliding ROWS/RANGE frames stay O(n), not O(n·w). `min`/`max`/
  `median` need a re-scan or monotonic deque. **Plan this into the aggregator
  interface now** even though the Foundation only uses whole-partition folds.
- **Op classification** (Arquero's `op` table): tag each function
  `rowwise | reduction | analytic`; analytic ops illegal outside `.over()`.
- **Semantic-layer fan-out (Malloy) → row-grain + `distinctBy` (decided, §10.1):**
  `.over(keys)` folds over the rows actually present, so a one-to-many join inflates
  **additive** aggregates (`sum`/`count`/`mean`). The escape hatch is an explicit
  `distinctBy` grain key — `sum(cost).over({ distinctBy: service })` dedups before
  folding; `min`/`max`/`count(distinct)` are naturally symmetric and need nothing.
  Automatic grain-aware **Measures** (§5) are the fuller successor, deferred past
  the Foundation.

### Output shape — fold, broadcast & expand

The value kinds form a small cardinality lattice — **Scalar** (0-D) · **Column** /
**Row** (1-D) · **Table** (2-D) — connected by three transitions:

- **fold** (collapse a dimension): `Table → Scalar` (whole-column aggregate);
  `GroupedTable → Table` (rollup).
- **broadcast** (fold per partition, keep the rows): `.over()` → `Table → Column`.
- **expand** (lift a dimension): `Scalar → Column` (repeat to N rows); and the
  relational `Column-of-lists → Table` (`unnest` — see below).

Over a `Table`, a CEL expression's output shape is **structure-driven** — the same
rule SQL/Polars/dplyr use (aggregate context vs window/mutate context):

- built from **≥1 aggregate + constants only** — no _free_ per-row ref, no `.over()`
  — → **fold → `Scalar`**: `mean(cost)`, `sum(a) / sum(b)`, `max(x) - min(x)`.
- **any free** per-row ref **or** an `.over()` window → **per-row → `Column`**, with
  global aggregates broadcast: `cost`, `cost / mean(cost)`, `mean(cost).over(region)`.

The aggregate rewrite (§8) tracks which refs appear inside an aggregate. The
classifier uses that information and needs no additional expression analysis.
A pure-constant `1 + 2` has no aggregate and stays a broadcast `Column`, as it
does today.

**Expand is implicit; fold is never.** A `Scalar` in a column slot
(`@expr/derive`/`map`) is **expanded** to a full column, so `derive({ avg:
"mean(cost)" })` yields a column of the average. But a multi-row `Column` is **never**
silently folded to a `Scalar` — you must name the aggregation (`mean(col)`); "which
reduction?" is otherwise ambiguous (SQL agrees: no column→scalar without an
aggregate).

**Today's gap.** `@expr/cel` hardcodes `Table → Column`
([cel_compiler.ts](../../../../packages/frames/src/shared/blocks/nodes/expressions/cel/cel_compiler.ts)),
so `mean(cost)` returns a length-N broadcast column, not a scalar; and `coerceScalar`
([lift.ts](../../../../packages/frames/src/shared/values/lift.ts)) only unwraps a **1-row**
Table — so there is no clean client-side fold-to-scalar today (you push to SQL via
`@expr/scalar` over `@expr/query` `select avg(cost)`). The fix is the dispatch rule
above: return the scalar the fold **already computes** instead of broadcasting it,
add `coerceColumn(scalar, numRows)` for the expand side, and teach
`@expr/derive`/`map` to expand a `Scalar` rather than throw.

**IR / push-down.** A pure fold `mean(cost)` → `avg(cost)` (a scalar subquery, no
`OVER` — reuses the `@expr/scalar` + `@expr/query` path); a broadcast
`cost / mean(cost)` → `avg(cost) OVER ()`. Same `AggregateFn` (§4.3), two emit forms
chosen by context.

### Fold vs. expand — why one fits CEL and the other doesn't

CEL over a `Table` compiles to a **per-row closure** — `(row) → value` — so its
output is **aligned to the input row space**: same length, same identity (cell _i_ ↔
row _i_). That contract decides which transitions belong in CEL:

- **map** (N→N) _is_ the contract — one value per row.
- **fold** (N→1) bends it only briefly: the aggregate is computed once and is then a
  _constant_, which re-aligns to the row space by broadcast. A scalar is a degenerate
  column, so the fold composes back in.
- **expand / unnest** (N→M rows) operates on the **row space itself**, not on the
  values within it. One input row becomes a _data-dependent_ number of output rows,
  and output row _j_ no longer corresponds to input row _j_. No `(row) → value`
  closure can emit a variable number of rows.

The decisive, concrete reason: the row index is **shared by every column**, so
unnesting one column forces every _sibling_ column to be repeated to stay aligned —
it is a whole-table **gather**, not a single-column computation. A CEL expression
yields exactly one column and cannot touch the shared index; `unnest` by definition
must rewrite it.

```
input (2 rows):  {svc: checkout, tags: [a,b]}, {svc: pay, tags: [c]}

map     size(tags)       → [2, 1]                         2 rows, aligned 1:1
fold    sum(size(tags))  → 3                              1 value (→ [3,3] if broadcast)
unnest  explode(tags)    → {checkout,a} {checkout,b} {pay,c}   3 rows — svc duplicated
```

`map` and `fold` keep the 2-row index (fold via a broadcastable constant); `unnest`
yields **3 rows** and had to duplicate `svc` — it rebuilt the index every column
shares. This mirrors SQL's own grammar: scalar functions and aggregates live in
`SELECT` (value position); set-returning functions (`UNNEST`, `arrayJoin`,
`generate_series`) live in `FROM` / lateral (relational position). And the two are
**inverses across that boundary** — `array_agg`/nest is a _fold_ (rows → one list
value); `unnest` is its mirror (one list value → rows). Fold sits on the value side
(CEL); unnest on the relational side (the table layer, beside `@expr/derive` /
`@expr/filter`).

**Consequences of keeping `unnest` out of CEL.**

- _Win (the reason):_ every `@expr/cel` stays a **total `row → value` function** —
  fixed output length, stable identity. That single invariant is what keeps push-down
  (→ a `SELECT` scalar/aggregate), composition with `derive`/`filter`, the
  four-primitive taxonomy, and the worker "column-in / column-out" contract all
  simple. A row-multiplying expression would force _every_ one of those to cope with
  variable-length, re-indexed output.
- _Cost:_ row-multiplication is an explicit step — an `@expr/unnest` **table op**
  beside `derive`/`filter`, not an inline expression — so you can't write
  `derive({ t: "unnest(tags)" })`.
- _Why the cost is small:_ most array-column work is **per-row list ops**
  (`size(tags)`, `listSum(latencies)`) — that is **map**, fully in CEL. `unnest` is
  only for when list elements must become **separate rows** (to filter/group/join
  _across_ them), and that case almost always wants the row's other columns kept
  aligned — i.e. a **lateral join**, which is relational wherever you write it.
  Putting `unnest` in CEL wouldn't remove the join; it would only hide one inside an
  expression.

---

## 4. Execution model — converge CEL onto the existing IR

Today there are **three** independent execution front-ends in the repo, two of
which already share one IR:

| Front-end                  | Lowers to                             | Runs where                                                         |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `@expr/cel`                | per-row **closures** (`compileNode`)  | client only                                                        |
| `@expr/query` (structured) | **`QueryNode`** + `InMemoryQueryPlan` | **SQL** (`renderQueryNode`) _or_ **Arrow** (`executeInMemoryPlan`) |

The query layer **already has the dual lowering** this design wants (one plan →
ClickHouse SQL _or_ in-memory flechette `Table` ops). See
[`packages/sql/src/shared/query_node.ts`](../../../../packages/sql/src/shared/query_node.ts),
[`packages/clickhouse-sql/src/shared/render_query_node.ts`](../../../../packages/clickhouse-sql/src/shared/render_query_node.ts),
and [`packages/frames/src/shared/db/execute_in_memory_plan.ts`](../../../../packages/frames/src/shared/db/execute_in_memory_plan.ts)
(which even documents the semantic divergences between the two engines — UTF-16 vs
UTF-8 `ORDER BY`, `columnMeta` survival — exactly the drift a shared IR is meant
to contain).

**The decision: extend the existing `QueryNode` IR with the expression nodes CEL
needs and reuse its two lowerings.** CEL becomes a _third front-end producing
the same IR_. The shared IR enables SQL push-down and preserves the closure path
for pure per-row client evaluation.

### 4.1 What `QueryNode` has and what it's missing

`QueryNode` ([query_node.ts](../../../../packages/sql/src/shared/query_node.ts)) is
a discriminated union with `q.*` constructors + a `qsql` tagged template:
`param` · `identifier` · `raw` · `structured` · `query` · `macro` · `concat`. It
already nails two things the prior art says you need:

- **Logical parameter types**: `QueryLogicalType`
  (`string|bool|int32|int64|…|json`). Dialect-specific expressions use raw SQL.
- **Dialect-agnostic macros that render per-dialect** (`time_bucket`, `timerange`,
  `timestamp`, `time_interval`) against a `QueryRenderContext`.

The query IR represents scalar calls, aggregates, window specifications, and
`OVER` applications. CEL still needs registry-backed function references and an
estimator node so the planner can choose SQL or in-memory execution.

### 4.2 Query IR — calls, aggregates, windows, and estimates

Function calls and aggregates are expressions. A window specification is a
reusable node; `QueryOverNode` applies it to an expression, and
`QueryNamedWindowNode` binds it in a SELECT `WINDOW` clause. The estimator node
remains proposed. `distinctBy` belongs to measure lowering because it describes
the input grain of an aggregate rather than SQL aggregate-call syntax.

```ts
interface QueryFunctionCallNode {
  function_call: { name: QueryFunctionName; arguments: QueryExpressionNode[] };
}
interface QueryAggregateCallNode {
  aggregate_call: {
    name: QueryFunctionName;
    arguments: QueryAggregateArguments;
    filter?: QueryExpressionNode;
  };
}
interface QueryWindowNode {
  window_specification: {
    partition_by?: QueryExpressionNode[];
    order_by?: QuerySortNode[];
    frame?: QueryWindowFrame;
  };
}
interface QueryOverNode {
  over: {
    expression: QueryExpressionNode;
    window: QueryWindowNode | QueryWindowReferenceNode;
  };
}
interface QueryNamedWindowNode {
  named_window: { name: string; window: QueryWindowNode };
}

// Proposed estimator application; the model artifact is resolved out-of-band (§7).
interface QueryEstimateNode {
  estimate: { function: QueryFunctionName; model: ModelRef; arguments: QueryExpressionNode[] };
}
```

### 4.3 The function registry — one entry, two lowerings

Each function has one registry entry with **(a)** a SQL emitter (Calcite
`SqlDialect` shape — per dialect)
and **(b)** an Arrow executor (DataFusion `ScalarUDF`/`AggregateUDF`/`WindowUDF`
shape). Reductions reuse our existing `Aggregator`
([aggregator.ts](../../../../packages/table/src/ops/aggregator.ts)).

```ts
interface ScalarFn {
  signature: Signature; // logical arg types → return type
  emitSql(dialect: Dialect, args: QueryExpressionNode[]): QueryExpressionNode | null; // null = can't push down
  invoke(args: ArrowColumn[]): ArrowColumn; // the closure / vectorized kernel
}
interface AggregateFn {
  signature: Signature;
  emitSql(dialect: Dialect, args: QueryExpressionNode[]): QueryExpressionNode | null;
  aggregator: Aggregator; // existing init/step/(remove?)/finalize + I/O types
}
```

**Pull-up fallback (the key flexibility):** when `emitSql` returns `null` for the
active dialect, the planner _keeps that node in the in-memory/worker stage_ and
pushes down only the sub-tree that can be expressed. This is how ML ops (no SQL
form) coexist with pushable arithmetic in one expression, and how a new ClickHouse
function can be added as SQL-only or worker-only without blocking the other path.

### 4.4 Worked example — `cost / sum(cost)`

Front-end (CEL) lowers `cost / sum(cost)` to:

```
call("core:divide", [ ident("cost"),
                      aggregate("stats:sum", [ ident("cost") ]) ])
```

- **SQL lowering** (`renderQueryNode` + registry `emitSql`), pushed into the view:
  ```sql
  cost / sum(cost) OVER ()      -- ClickHouse; Doris/DuckDB via their Dialect
  ```
  (`emitSql` for `stats:sum` with no partition emits `sum(x) OVER ()`; the divide
  is `core:divide`.)
- **Arrow lowering** (client/worker): this is exactly the **Foundation** (§8) —
  fold `sum(cost)` once via the `Aggregator`, broadcast the scalar, run the
  per-row `divide` closure. `executeInMemoryPlan` is extended to evaluate
  `aggregate`/`window` nodes; the existing `compileNode` closure path stays the
  fast lane for pure row-wise calls.

Same definition, two engines, one type-derivation pass — no drift between what
ClickHouse computes and what the client computes.

### 4.5 Why not Substrait as the pivot

Substrait is the right _shape_ (mirror its `Expression` oneof and scalar/aggregate/
window layering) and a fine future _egress_ format (Arrow-Flight, external
engines). But it **cannot be our push-down path**: there is **no ClickHouse or
Doris Substrait consumer** (the only ClickHouse route is Gluten→Velox over JNI,
which emits no ClickHouse SQL), and **Substrait has no SQL emitter by design** —
"IR → SQL dialect" is Ibis/Calcite/SQLGlot territory, which is exactly what
`renderQueryNode` already is. Keep the IR Substrait-shaped; add a Substrait export
adapter only if/when an external engine needs it.

### 4.6 Worker-side optimizations to adopt (Velox)

When the Arrow executor moves to a worker (§6), borrow Velox's expression-eval
playbook: compile the IR tree once; **CSE**, **constant-folding**, Arrow
**dictionary peeling** (evaluate over distinct dictionary values, re-wrap by
index — huge for low-cardinality string columns), and a **flat-no-nulls** fast
path. That's where worker throughput comes from.

### 4.7 Boundary discipline — nothing depends on where an aggregate runs

CEL aggregate semantics are defined as **push-down-equivalent**: a result must be
identical whether folded client-side (closures / `executeInMemoryPlan`) or pushed
into SQL (`renderQueryNode`), so _where_ it runs is a pure optimization. The hazard
is a **partial** client table — a `LIMIT`/top-N or a fan-out join means the client
holds only a subset, so a client-side `sum` ≠ the pushed-down `sum`. The query
layer already knows when it applied a limit, so until real push-down exists the
Foundation **guards completeness**: it refuses (or surfaces) an aggregate over a
known-partial source rather than silently fold a subset. Designed _for_ push-down,
but nothing is ever allowed to silently land on the push-down decision. See §10.2.

---

## 5. The semantic tier — measures (MetricFlow/Cube)

Since Frames is a semantic layer, model a **measure** as
`{ aggregation, innerExpr, grain, filters, additivity }` — the CEL expression is
the _inner_ per-row expr; the measure wraps it with an aggregate + a grain. Compile
measure → plan node → dialect SQL (never straight to a string; both MetricFlow and
Cube learned this). Reserve a **pre-aggregation / rollup** concept → maps cleanly
to ClickHouse `AggregatingMergeTree` / materialized views, and to our existing
`rollupTable` ([rollup.ts](../../../../packages/table/src/ops/rollup.ts))
on the in-memory path. `additivity` (additive / semi-additive / non-additive) +
`grain` are what let the planner answer a measure from a rollup and avoid the
Malloy fan-out trap. Until measures land, CEL stays **row-grain** with an explicit
`distinctBy` escape hatch (§10.1) — measures are the automatic, grain-aware
successor, not a Foundation dependency.

---

## 6. Worker offload & (near-)zero-copy — deep dive

No worker infrastructure exists in the repo today (clean slate). The target is a
**Mosaic-style Coordinator** with **flechette's IPC round-trip as the boundary**,
**Transferable by default**, and **SharedArrayBuffer only for resident ML working
sets**.

```
main thread                                   worker pool (N)
┌────────────────────────────┐                ┌──────────────────────────────┐
│ flechette Tables/Columns   │                │ op/kernel registry           │
│ Coordinator                │   IPC bytes    │  (closure | in-memory-plan |  │
│  • priority queue          │  ───────────►  │   WASM | transformers.js)     │
│  • dedup + consolidation   │   transfer     │ tableFromIPC → run → toIPC    │
│  • LRU result cache        │   [ArrayBuf]   │                               │
│  • Connector (worker)      │  ◄───────────  │ postMessage(out,[out.buffer]) │
└────────────────────────────┘   transfer     └──────────────────────────────┘
      Comlink proxy + a custom Arrow transfer-handler hide the boundary
```

### 6.1 The boundary contract (copy DuckDB-wasm / Mosaic)

```ts
// main → worker: encode once, transfer the single backing buffer.
const ipc = tableToIPC(table, { format: 'stream' }); // flechette
worker.postMessage({ op, ipc }, [ipc.buffer]); // zero-copy move
// worker → main: same, in reverse.
```

**Do NOT `postMessage` flechette/Arrow `Column`/`Vector` objects.** Structured
clone drops their prototypes (they arrive as empty objects), and Arrow frequently
packs many columns into one backing `ArrayBuffer`, so transferring one column's
buffer **neuters the whole table**
([apache/arrow#39017](https://github.com/apache/arrow/issues/39017)). The IPC
round-trip is the only _robust_ near-zero-copy path; raw buffer-detach + metadata
re-send is a profiled optimization, not the default.

### 6.2 Transferable vs SharedArrayBuffer

- **Transferable `ArrayBuffer`** = cheap _move_ (sender's buffer detaches), no
  headers — **the default**. Fine for push-compute-get-result: transfer the IPC
  bytes in, transfer the result IPC back.
- **SharedArrayBuffer** = true shared memory, but costs site-wide **COOP/COEP**
  cross-origin isolation, manual `Atomics`, and self-allocated **8-byte-aligned**
  buffers (flechette/arrow allocate plain `ArrayBuffer`s by default). Reach for it
  **only** when the _same_ large columns are read repeatedly without round-tripping
  — i.e. an **iterative ML training loop or a resident working set** (the future
  ML case), not for one-shot ops.

### 6.3 Coordinator & Connector interfaces (Mosaic)

```ts
interface ComputeRequest {
  plan: QueryNode | InMemoryQueryPlan;
  inputs: ArrowTableRef[];
  priority: 'high' | 'low';
}

interface Connector {
  // worker | socket | rest — all return Arrow IPC
  submit(req: ComputeRequest, signal: AbortSignal): Promise<Uint8Array /* Arrow IPC */>;
}

interface Coordinator {
  request(req: ComputeRequest): Observable<Table>; // guaranteed
  prefetch(req: ComputeRequest): void; // speculative, Priority.Low
  clearCache(): void;
}
```

- **Queue + priority:** guaranteed `request` vs throttled/coalesced `prefetch`.
- **Consolidation:** merge compatible concurrent ops over the _same_ input columns
  into one round-trip, then slice results back out — directly reuses the
  query layer's CSE instinct.
- **LRU result cache** keyed by `(planHash, inputIdentity)`.
- **Reactive `Param`/`Selection` consumers** support cross-filtering through the
  existing rxjs `ReadableContext` and `ExpressionInstance` APIs
  ([expression_instance.ts](../../../../packages/frames/src/shared/blocks/runtime/expressions/expression_instance.ts)).
  A Connector-backed instance can expose its results as an `Observable<Table>`.
- **Comlink** (1.1 kB) hides the `postMessage` plumbing; register a **custom
  transfer handler** for Arrow so `Table` args auto-encode to IPC and their buffers
  auto-transfer.

### 6.4 The connector is the seam for everything later

Because every Connector returns Arrow IPC, the _consumer never changes_ as the
backend evolves: closure-worker today → in-memory-plan-in-worker → WASM kernel
(DataFusion/arrow2) → remote compute server → transformers.js estimator. That one
indirection is what lets SQL push-down, heavier compute, and ML ops slot in
without reworking the reactive runtime.

---

## 7. The estimator primitive — ML + log categorization (deep dive)

Mirror scikit-learn's `fit`/`transform` split, but make the **state a first-class,
serializable artifact** (Drain3 `save_state`, ONNX weight blobs, ClickHouse
`-State`) and make **apply a stateful callable that inits once per worker** (Ray
`map_batches` callable-class; HF `map(batched=True)`).

```ts
interface Estimator<TIn, TOut, M> {
  // M = learned-model artifact
  fit(input: AsyncIterable<RecordBatch<TIn>>): Promise<M>; // dataset-spanning, multi-pass OK
  partialFit?(model: M, batch: RecordBatch<TIn>): M; // online (Drain add_log_message, river)
  serialize(model: M): EstimatorArtifact; // tagged envelope (external variants) → workspace file store
  deserialize(a: EstimatorArtifact): M; // load-once in the worker
  load?(ref: ModelRef): Promise<M>; // external weights (fit === null)
  transform(model: M, batch: RecordBatch<TIn>): RecordBatch<TOut>; // per-row apply, frozen model
}
```

**State envelope (decided, §10.3).** One artifact with **external-variant** `state`
(matching the repo's discriminated-union convention and `QueryNode`'s single-keyed
wrappers) — a uniform loader, varied payload:

```ts
interface EstimatorArtifact {
  fn: string; // "logs:drain"
  version: number;
  state:
    | { json: unknown } // diffable — Drain templates; reviewed as a text diff in a PR
    | { blobRef: { ref: string; runtime: string } } // content-addressed — ONNX/safetensors weights in LFS
    | { mergeable: { state: unknown } }; // monoid — has merge(); composes across shards/time, auto-resolves conflicts
}
```

**Posture:** prefer `json` (the platform's point is human-reviewable, committable
models); allow `blobRef` as the content-addressed exception (bytes out-of-band, a
diffable pointer + metadata inline); **require `merge()` for `mergeable` state** so
partial fits compose and conflicts resolve via the monoid, not a manual 3-way merge.

### 7.1 Model artifacts live in the versioned file store — a deep synergy

The model is **detached data, not stored on `this`** — so it's cacheable,
shippable to a worker, _and versionable_. Noemata's
`WorkingDirectory`
([working_directory.ts](../../../../packages/cwd/src/shared/working_directory/working_directory.ts))
already gives us `read`/`write`/`bulk` + `vcs: VersionControl | null`, layered by
the `Workspace` (local overlay → commit). So:

- **`fit`** writes `serialize(model)` to a file path → a **versioned artifact**.
- **`transform`** reads it (load-once per worker) and applies per batch.
- Because the workspace is the same one agents/users stage changes in (per the
  project's core workflow: _"agent edits live in these workspaces… allowing a user
  to validate and commit agent-proposed changes"_), **a fitted model becomes a
  reviewable, committable file** — fit on a sample, eyeball the templates/clusters,
  commit when good. The semantic layer's versioning _is_ the model registry.
- **`freeze` = pin a model version** → deterministic inference (Drain3 `match` vs
  `add_log_message`).

### 7.2 Log categorization (the motivating case)

Online estimator over **Drain3**: state = parse-tree + cluster map + masker config,
serialized via the `serialize`/`deserialize` pair into the workspace.
`add_log_message` = `partialFit` + `transform` (emits `cluster_id` + may mutate
state); `match` = frozen `transform`. Because **ClickHouse ships the same
algorithm**, the registry's dual lowering means this op can _also_ push down — fit
client-side on a sample, or delegate clustering to ClickHouse over full cardinality,
behind one definition.

### 7.3 Apply path

Stateful callable, **init-once-per-worker** (Ray actor pattern), prefer **lazy**
application (HF `set_transform`) so transform columns don't materialize until
consumed. For embeddings: batch = one Arrow chunk → transformers.js / ONNX-Web in
the worker → `[n, d]` tensor → new column. SAB-backed resident weights (§6.2) when
the loop is iterative.

---

## 8. Foundation — the first increment

Everything above is the north star. The **first build** is the **reduction
primitive** — global + partitioned scalar aggregates — the prerequisite for
windows, sketches, and the broadcast machinery. It ships `cost / sum(cost)`
immediately and reuses the existing `Aggregator` framework.

**Reuse (do not reinvent):**

- `Aggregator` + bundled `sum/count/mean/min/max`
  ([aggregator.ts](../../../../packages/table/src/ops/aggregator.ts),
  [aggregators.ts](../../../../packages/table/src/ops/aggregators.ts)) —
  gives the fold _and_ the static output type, SQL null-skip already baked in.
  **Add an optional `remove?`** to the interface now (retractable) so windows (§3)
  don't force a later breaking change.
- `groupbyTable` ([groupby.ts](../../../../packages/table/src/ops/groupby.ts))
  for `.over(keys)`.
- Single seam: `compileCEL`
  ([compile.ts](../../../../packages/frames/src/shared/blocks/nodes/expressions/cel/compile.ts))
  and `evaluateCELColumn`
  ([evaluate_column.ts](../../../../packages/frames/src/shared/blocks/nodes/expressions/cel/evaluate_column.ts)).
  Every consumer (`@expr/cel`, `@expr/derive`, `@expr/filter`, sync
  `Table.derive/filter`) funnels through these.

**Approach — compile-time rewrite + bind-as-context.** An aggregate's value is
constant per row/partition, so compute it once in `evaluateCELColumn` and bind it
into the row context by a synthetic name; the per-row hot-path compiler
(`compile_node.ts`) stays untouched. A self-contained pre-pass rewrites aggregate
nodes to synthetic ids. **Output shape** follows the §3 structure-driven rule: a
pure-aggregate expression over a Table **folds to a `Scalar`** (e.g. `mean(cost)`
for a gauge) while a mixed expression stays a `Column` — one branch in
`cel_compiler.ts`'s dispatch — and `values/lift.ts` gains a `Scalar → Column`
broadcast (`coerceColumn`) so a folded scalar fills a column slot (`coerceScalar`
already covers the fold direction).

| File                                          | Change                                                                                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `values/ops/aggregator.ts`                    | add optional `remove?` (retractable) to the interface                                                                                                                                                   |
| `values/ops/aggregators.ts`                   | **add** `stddev` (sample), `percentile(p)` (sorted, linear interp), `median`                                                                                                                            |
| `cel/aggregates.ts`                           | **new** — `CEL_AGGREGATES` registry, percentile factory, `AggregateBinding`, `resolveAggregator`                                                                                                        |
| `cel/extract_aggregates.ts`                   | **new** — pre-pass: rewrite aggregate `call` / `over` rcall → synthetic ids; compile the value-arg sub-closure via the unchanged `compileNode`; carry `partitionKeys?`                                  |
| `cel/validate.ts` (+ `validateCELAggregates`) | aggregate arities; handle `over`; reject nested aggregates / non-column partition keys / bad percentile `p`                                                                                             |
| `cel/resolve_output_type.ts`                  | aggregate `call` + `over` rcall → aggregator `outputType`                                                                                                                                               |
| `cel/evaluate_column.ts`                      | fold aggregates (global → scalar in ctx; partitioned → `groupbyTable`, scatter per-group value to a synthetic per-row column) before the row loop; coerce `bigint→number` for float64-input aggregators |
| `cel/compile.ts`                              | run validation + extract; expose `aggregates` on `CompiledCELExpression`                                                                                                                                |
| `cel/cel_errors.ts`                           | **add** `CELAggregateError`                                                                                                                                                                             |
| `cel/stdlib.ts`                               | replace the `TODO: aggregates` block with an implemented-design note                                                                                                                                    |

**Functions now:** `sum, count, min, max, mean, stddev, median, percentile(x, p)`
— global and `.over(keys)` partitioned, with an optional `.over({ distinctBy })`
grain-dedup for fan-out joins (§10.1).

**Semantics (decided):** SQL null-skip (inherited); `count`→Int, others→Float;
`stddev` sample (n−1, null when n<2); `percentile`/`median` exact sorted linear
interpolation, `p` a literal in `[0,1]`; partition keys must be source columns;
nested aggregates rejected; aggregates **allowed in filter** (`cost > mean(cost)`,
QUALIFY-like) since the compiler is context-agnostic. Aggregates are **row-grain**
with an optional `distinctBy` dedup key (§10.1). Semantics are
**push-down-equivalent**, so the Foundation **guards completeness** — it refuses an
aggregate over a source the query layer marks partial (`LIMIT`/top-N) rather than
fold a subset (§4.7, §10.2).

**Verification:** unit tests in `cel/evaluate_column.test.ts` (ratios sum to 1
global & per-group; multi-key `.over`; null-skip; `count`→Int; percentile/median/
stddev), `cel/probe.test.ts` (nested-aggregate & bad-`over` errors; filter
context), `cel/resolve_output_type.test.ts` (agg/over types),
`values/ops/aggregators.test.ts` (new aggregators). Run
`pnpm test:run packages/frames/src/shared/blocks/nodes/expressions/cel packages/frames/src/shared/values/ops`
(full output → temp log), then `pnpm all`.

---

## 9. Staging / roadmap

1. **Now — Reduction foundation** (§8). Unblocks everything; shaped to grow into
   the IR + retractable aggregator; row-grain + `distinctBy`, completeness-guarded
   so results stay push-down-equivalent.
2. **Next — Window functions** (§3): order key (`_ts`) + frames (row & time range)
   → moving/time-windowed aggregates, rate, cumulative, lead/lag.
3. **Then — Converge on the IR** (§4): extend `QueryNode` with `call`/`aggregate`/
   `window` nodes + the function registry (emitSql + invoke + pull-up fallback);
   route CEL aggregates through `renderQueryNode` (push-down) and the extended
   `executeInMemoryPlan` (Arrow).
4. **Then — Worker coordinator** (§6): Mosaic-style Coordinator, flechette-IPC
   connector, consolidation + cache, Transferable boundary.
5. **Then — Estimator primitive** (§7): log categorization (Drain3), embeddings,
   online anomaly/change-point; model artifacts in the versioned workspace.
6. **Parallel — Histograms:** reduction with List/Struct output + a render block;
   prefer SQL push-down for high cardinality.

## 10. Decisions (resolved)

The three open forks are decided. Each notes the choice, a worked example, and
where it lands in the doc.

### 10.1 Aggregate grain → **row-grain + `distinctBy` escape hatch**

CEL reductions fold over the rows actually present (row-grain). For one-to-many
joins, an explicit `distinctBy` grain key dedups before folding. Automatic
grain-aware **Measures** (§5) are the eventual successor, but are _not_ a
Foundation dependency. Additive aggregates (`sum`/`count`/`mean`) are the ones that
need it; `min`/`max`/`count(distinct)` are naturally symmetric.

```
service ⋈ spans → 5 rows   (checkout $100 ×3 spans, payments $200 ×2 spans)

sum(monthly_cost)                               → 700   ❌  fan-out inflates (×spans)
sum(monthly_cost).over({ distinctBy: service }) → 300   ✅  one row per service
```

_Reflected in:_ §3 (the `distinctBy` option + fan-out pitfall), §5, §8.

### 10.2 Push-down timing → **design for push-down; never let a result depend on the boundary**

The IR/push-down (§4) is the target, and aggregate semantics are defined as
**push-down-equivalent** — identical whether folded client-side or in SQL, so
_where_ they run is a pure optimization. Until real push-down exists, the
Foundation computes client-side **but guards completeness**: it refuses (or
surfaces) an aggregate over a table the query layer knows is partial, so nothing
silently lands on a wrong answer that push-down would have changed.

```
top-100 services by cost (LIMIT 100), derive  share = cost / sum(cost):

client fold over the 100 rows          → share of the top 100      ❌  silently partial
guard: source is LIMITed → refuse/warn → (no wrong result ships)   ✅
SQL push-down: cost / sum(cost) OVER () → true share of all rows   ✅
```

_Reflected in:_ §4.7 (boundary discipline), §8 (completeness guard in scope), §9.

### 10.3 Estimator state → **one tagged envelope, external variants**

A single `EstimatorArtifact` with **external-variant** `state` (repo convention;
mirrors `QueryNode`'s single-keyed wrappers). Prefer the diffable `json` variant so
models are PR-reviewable; `blobRef` is content-addressed (bytes in LFS, a reviewable
pointer + metadata inline); `mergeable` carries a `merge()` monoid so partial states
compose and conflicts auto-resolve.

```ts
state:
  | { json: unknown }                              // Drain templates — reviewed as a text diff
  | { blobRef: { ref: string; runtime: string } }  // ONNX/safetensors weights — content-addressed
  | { mergeable: { state: unknown } };             // t-digest / cluster sets — merge() monoid
```

_Reflected in:_ §7 (the `Estimator` signature + `EstimatorArtifact` envelope).

---

## Appendix — sources

- **uwdata lineage:** [Mosaic](https://github.com/uwdata/mosaic) ·
  [Mosaic Core](https://idl.uw.edu/mosaic/core/) ·
  [Coordinator API](https://idl.uw.edu/mosaic/api/core/coordinator.html) ·
  [flechette](https://github.com/uwdata/flechette) ·
  [Arquero `rolling.js`](https://github.com/uwdata/arquero/blob/main/src/helpers/rolling.js) ·
  [Vega window](https://vega.github.io/vega/docs/transforms/window/) ·
  [VL joinaggregate](https://vega.github.io/vega-lite/docs/joinaggregate.html)
- **Windows/aggregation:** [Polars `over`](https://docs.pola.rs/api/python/dev/reference/expressions/api/polars.Expr.over.html) ·
  [Polars `rolling`](https://docs.pola.rs/api/python/dev/reference/expressions/api/polars.Expr.rolling.html) ·
  [Ibis windows](https://ibis-project.org/reference/expression-generic) ·
  [SQL frame (jOOQ)](https://www.jooq.org/doc/latest/manual/sql-building/column-expressions/window-functions/window-frame/) ·
  [Malloy aggregate locality](https://docs.malloydata.dev/documentation/language/aggregates)
- **IR / engines:** [Substrait expressions](https://substrait.io/expressions/scalar_functions/) ·
  [Substrait extensions](https://substrait.io/extensions/) ·
  [Substrait powered_by](https://substrait.io/community/powered_by/) ·
  [Ibis+Substrait+DuckDB](https://ibis-project.org/posts/ibis_substrait_to_duckdb/) ·
  [Velox expression eval](https://facebookincubator.github.io/velox/develop/expression-evaluation.html) ·
  [DataFusion Exprs](https://datafusion.apache.org/library-user-guide/working-with-exprs.html) ·
  [Calcite SqlDialect](https://calcite.apache.org/javadocAggregate/org/apache/calcite/sql/SqlDialect.html) ·
  [CEL overview](https://cel.dev/overview/cel-overview)
- **Zero-copy/workers:** [Transferables (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects) ·
  [SharedArrayBuffer (MDN)](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer) ·
  [apache/arrow#39017](https://github.com/apache/arrow/issues/39017) ·
  [DuckDB-wasm](https://duckdb.org/2021/10/29/duckdb-wasm) ·
  [Comlink](https://github.com/GoogleChromeLabs/comlink) ·
  [Gandiva](https://arrow.apache.org/blog/2018/12/05/gandiva-donation/)
- **ML / estimators / logs:** [scikit-learn dev contract](https://scikit-learn.org/stable/developers/develop.html) ·
  [Drain3](https://github.com/logpai/Drain3) ·
  [ClickHouse log clustering = Drain3](https://clickhouse.com/blog/improve-compression-log-clustering) ·
  [ClickStack event patterns](https://clickhouse.com/blog/event-patterns-clickstack) ·
  [CH aggregate combinators](https://clickhouse.com/docs/sql-reference/aggregate-functions/combinators) ·
  [transformers.js](https://huggingface.co/docs/transformers.js/index) ·
  [Ray map_batches](https://docs.ray.io/en/latest/data/api/doc/ray.data.Dataset.map_batches.html) ·
  [ruptures (PELT)](https://github.com/deepcharles/ruptures) ·
  [river (online)](https://riverml.xyz/dev/api/overview/)
