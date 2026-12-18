---
title: "ClickHouse SQL: it's almost a programming language, for better or worse"
description: 'ClickHouse has over 2,000 functions and nearly 2,000 settings. That catalog allows it to be the fastest engine for a broad set of use cases. Agents especially can take advantage of its vast set of capabilities, but it is also a potential footgun.'
date: 2026-12-17
thumbnail: ../../assets/blog/clickhouse-sql-is-almost-a-programming-language/thumbnail.png
---

The first time I heard of ClickHouse was when Elastic acquired Optimyze for their eBPF-based continuous profiling product. I helped them out briefly to integrate with Elasticsearch and Kibana, where I could witness their struggle (and frustration) with making Elasticsearch answer their queries quickly enough to even be able to ship the feature. They previously built it on top of ClickHouse, which handled this workload much better. Ultimately, an Elasticsearch plugin was implemented, and I'm pretty sure even that didn't get close to ClickHouse's performance.

That experience made me first apply to ClickHouse, and when that did not work out, build an Observability product on top of it (there's a proverb for this). I remember looking at their documentation and seeing over 30 functions that all calculate quantiles. Elasticsearch had two.

## A programming library disguised as a database

If you look at ClickHouse's catalog, it starts looking less like a SQL dialect, and more like a massive functional programming library:

| Engine                 |       Functions (distinct) |               Aggregates | Settings / pragmas |  Storage / table engines |        Data types |
| ---------------------- | -------------------------: | -----------------------: | -----------------: | -----------------------: | ----------------: |
| **SQLite `3.51`**      |                        199 |                      ~10 |         74 pragmas | 1 (+ 21 virtual modules) | 5 storage classes |
| **PostgreSQL `17.9`**  |                    2,209\* |                       54 |                378 | 1 (`heap`) + 6 index AMs |               107 |
| **DuckDB `2.0.1`**     |                  1,166\*\* |                       79 |                167 |      1 (+ 32 extensions) |                41 |
| **ClickHouse `26.10`** | **2,008** (+ 99 table fns) | **283 × 15 combinators** |          **1,956** |                   **85** |           **141** |

_\*Excludes ~510 internal/operator backing functions in `pg_catalog`. \*\*Includes scalar, aggregate, window, table, macro, and pragma functions._

To some extent, the goal of a database is to reduce the set of rows in a table to a manageable number, where it can be interpreted by a human. In many cases, you'd depend on application code to further process the rows - e.g. with formatting, or by joining in-memory data. If you want a faster query, you change the indexing of the table, or pre-process the data.

ClickHouse gives you many more options. For example:

- **Formatting and time-series gap filling:** `WITH FILL` inserts missing time buckets with zeros or interpolated values for charts, and `formatReadableSize` and `formatDateTime` format display values directly;
- **Composable aggregate combinators:** suffixes like `-If`, `-OrNull`, `-Map`, `-ForEach`, `-State`, and `-Merge` stack onto aggregates (for example, `countIf` for conditional counts or `sumForEach` across histogram buckets);
- **Parsing semi-structured text in SQL:** built-in JSON extraction (`JSONExtractString`, `JSONExtractKeysAndValues`), URL parsing (`extractURLParameter`, `domain`), IP helpers, and regex extraction instead of pulling raw strings into application code;
- **Reshaping responses without windowing boilerplate:** `LIMIT ... BY` returns the top N rows per group, `ARRAY JOIN` expands arrays into rows, and `COLUMNS('...')` selects columns by regex.

You can even do higher-order functions with lambdas!

## Fast or cheap, or both

Elasticsearch, by default, is actually not that much slower than ClickHouse. In fact, I was somewhat disappointed by ClickHouse's ability to load dashboards quickly. It didn't feel much faster than Elasticsearch on similar workloads, if it was faster at all. But it's not a fair comparison: Elasticsearch can give you answers very quickly for the standard use cases because it indexes ~everything by default. The price that the user pays is storage: ClickHouse (by default) compresses much better than Elasticsearch.

ClickHouse allows you to index columns too, and an optimized schema [comfortably beats Elasticsearch across the board](https://benchmark.clickhouse.com/). Conversely, Elasticsearch also allows you to turn off indexing, and it becomes much cheaper to store. The difference is philosophical: Elasticsearch's runtime fields are a dramatic performance cliff - often running orders of magnitude slower than indexed fields. It can only do cheap or fast. ClickHouse has optimized for unindexed access, which makes it cheap, fast, and both.

## Empowering and constraining agents with SQL

With agents writing and using more and more of our software, ClickHouse suddenly becomes an extremely compelling alternative to code:

- **Agents are SQL experts**: Even smaller models are well-versed in SQL - SQL has been around for years, and ClickHouse's introspection allows agents to understand its catalog even if part of it is not part of the training data. Syntax errors are rare, and agents are often better at writing (complex) SQL queries than humans.
- **Narrow sandboxing**: It's straightforward to constrain a query to be read-only, and table grants limit what an agent can read. You can also restrict the resources an agent can use [with quotas](https://clickhouse.com/docs/concepts/features/configuration/server-config/quotas). This limits the blast radius of what an agent can do. Code is much harder to protect.
- **No runtime needed**: The ~safety of SQL allows you to entirely skip a server runtime that executes privileged code. Queries are just plain text that are sent from the client, like a browser. There's no need for an additional container or process to transform UI requests into database requests, reducing the operational burden.
- **Push computation into the engine**: ClickHouse is fantastic at processing huge datasets. Your single-threaded Node.js application is _not_. Because of its flexibility, you can push computation into ClickHouse, freeing you up from network costs, serialization overhead and CPU contention in your runtime.

## An Observability experience that works for you

To fully leverage agent capabilities in a safe way, Noemata's primary language is SQL, and it is built on top of ClickHouse for this reason. This allows agents to build incredibly flexible UIs and workflows, without sacrificing performance, stability or consistency. For instance, a service map query is notoriously hard: its performance depends not just on the volume of the data, but also the cardinality, the schema, and protocols. Different strategies can be applied to keep performance realtime. Here's an example of using trace-coherent sampling:

```sql
SELECT
  parent.ServiceName AS source,
  child.ServiceName AS target,
  toUInt64(count() * {sample_mod:UInt64}) AS calls
FROM otel_traces AS child
INNER JOIN otel_traces AS parent
  ON child.TraceId = parent.TraceId
  AND child.ParentSpanId = parent.SpanId
WHERE child.ParentSpanId != ''
  AND child.ServiceName != parent.ServiceName
  AND cityHash64(child.TraceId) % {sample_mod:UInt64} = 0
  AND cityHash64(parent.TraceId) % {sample_mod:UInt64} = 0
GROUP BY source, target
ORDER BY calls DESC
```

But it can get far more complicated (and interesting) than this. Consider displaying an agent's session from Claude Code. Noemata's Claude Code integration ingests transcript logs from disk. Its `@block/session` component expects turns, so we build a query that filters for human prompts, uses windowing to assign turn IDs, and deduplicates response chunks to correctly sum the token counts:

```sql
WITH turns AS (
  SELECT
    Timestamp,
    RequestId,
    MessageRole,
    InputTokens,
    row_number() OVER (PARTITION BY RequestId ORDER BY Timestamp) AS chunk_n,
    sum(
      MessageRole = 'user' AND if(
        startsWith(MessageContent, '['),
        arrayExists(
          x -> JSONExtractString(x, 'type') != 'tool_result',
          JSONExtractArrayRaw(MessageContent)
        ),
        MessageContent != ''
      )
    ) OVER (ORDER BY Timestamp) AS turn_id
  FROM claude_messages
  WHERE SessionId = {session_id:String}
)
SELECT
  turn_id,
  min(Timestamp) AS started_at,
  sumIf(InputTokens, MessageRole = 'assistant' AND chunk_n = 1) AS turn_input_tokens
FROM turns
GROUP BY turn_id
ORDER BY turn_id
```

Even things like the alerting state machine and burn rate detectors use ClickHouse SQL directly instead of application code. This enables agents to build an Observability experience that works for you, instead of asking you to adjust to what the platform supports.

But that flexibility also comes with a cost.

## The Unbearable Weight of Massive Capabilities

| Engine                 |       Functions |  Settings |                     Binary | Idle memory (RSS) |
| ---------------------- | --------------: | --------: | -------------------------: | ----------------: |
| **SQLite `3.51`**      |             199 |        74 |        1.8 MiB (`sqlite3`) |           2.6 MiB |
| **PostgreSQL `17`**    |         2,209\* |       378 |      10.4 MiB (`postgres`) |          27.1 MiB |
| **DuckDB `2.0.1`**     |       1,166\*\* |       167 |        66.6 MiB (`duckdb`) |          42.5 MiB |
| **ClickHouse `26.10`** | **2,008** (+99) | **1,956** | **787 MiB** (`clickhouse`) |     **828.2 MiB** |

_Binary sizes and idle `VmRSS` (after `SELECT 1`) measured on Alpine Linux `aarch64` (musl): `sqlite3` 3.48 (`1.8 MiB` binary, `2.6 MiB` RSS; macOS 3.51 single-arch slice is `1.5 MiB`), `postgres:17-alpine` (`27.1 MiB` postmaster `VmRSS`; `24.2 MiB` cgroup anon+shmem across all 6 processes), standalone `duckdb` 2.0.1 CLI (`66.6 MiB` binary, `42.5 MiB` RSS), and `clickhouse-server` 26.10.2.103 (`787 MiB` binary, `828.2 MiB` RSS)._

ClickHouse is significantly heavier to run than other databases. Postgres and SQLite are not viable alternatives to ClickHouse, but DuckDB is (or at least, can become one), and it's an order of magnitude smaller than ClickHouse. Even if you take [chDB](https://clickhouse.com/chdb) (the embedded version of ClickHouse server), it's still at least 5 times bigger than DuckDB. The picture becomes slightly more worrisome if you look at binary size over time:

![ClickHouse binary size over time, rendered with Noemata](../../assets/blog/clickhouse-sql-is-almost-a-programming-language/clickhouse-binary-size-over-time.png)

This matters for Noemata, but also for the way that agents interact with ClickHouse. Agents will write complex SQL, and that complex SQL will end up in ClickHouse via dashboards or workflows. A database doesn't just process raw data - it also ends up parsing and planning a query, which consumes CPU as well.

Dashboards and workflows have different resource consumption characteristics: dashboard queries are often relatively straightforward, but come in bursts, and tend to query more data, leading to queries waiting on available CPU. Workflows and detections usually query small amounts of data, but end up spending a relatively large amount of time in the pre-execution pipeline, slowing down throughput.

This is clearly visible in Noemata's own telemetry. Pre-execution phases take a substantial share of median wall time across most query workloads:

![Individual pre-execution phases as a share of SELECT wall time](../../assets/blog/clickhouse-sql-is-almost-a-programming-language/select-pre-execution-phases.png)

_24-hour median per-query ratio of each phase timer (`QueryParseMicroseconds`, `QueryAnalysisMicroseconds`, `QueryPlanBuildMicroseconds`, `QueryPlanOptimizeMicroseconds`, `QueryPipelineBuildMicroseconds`) to `query_duration_ms` on ClickHouse `26.10` (`query_kind = 'Select'`, excluding inserts). Phase timers are shown individually because nested scalar subqueries can overlap `QueryAnalysis` with other phases; plan optimization and pipeline build also include MergeTree part/index selection and OS scheduling wait during those phases._

And on dashboard panels, more thread time is spent waiting for CPU than actually executing:

![SELECT query thread time: OS CPU wait, active CPU, and blocked time](../../assets/blog/clickhouse-sql-is-almost-a-programming-language/select-cpu-vs-wait.png)

_24-hour breakdown of `RealTimeMicroseconds` across `SELECT` workloads (excluding inserts): OS run-queue wait (`OSCPUWaitMicroseconds`), active CPU (`OSCPUVirtualTimeMicroseconds`), and remaining blocked time (I/O, locks, and other waits). Dashboard panels spend 49% of total thread time waiting for CPU cores and 27% running on CPU._

![SELECT CPU vs. OS CPU wait during live dashboard loads](../../assets/blog/clickhouse-sql-is-almost-a-programming-language/select-dashboard-wait-timeline.png)

_15-minute live window (`SELECT` queries only, excluding inserts) in 10-second buckets, with each query's CPU and run-queue wait prorated across `query_start_time` to `event_time`. Shaded bands mark dashboard loads (`>=10` panel queries starting in the bucket); during those bursts, `OS CPU wait` rises 2.5–3.5× above active CPU._

Clients are more often IO-bound than CPU- or memory-bound, with CPU often sitting unused. Having something like chDB available on the client could free up CPU from the ClickHouse servers for planning and parsing. Agents could be deployed with an available chDB node for this reason as well. But several hundred megabytes of memory is arguably too much, especially for agent workloads that run in the Cloud.

It is a testament to ClickHouse's engineering prowess that even in this age of clanker-based benchmaxxing, they come out on top regardless. That makes ClickHouse still the right choice for Noemata. Finding a way to slim down or at least slow down the weight increase will keep them at the top for a long time.
