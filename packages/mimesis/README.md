# @noemata/mimesis

OpenTelemetry-native synthetic telemetry generator for Noemata.

Mimesis builds OTLP-shaped traces, logs, and metrics from a small, fluent
builder API, schedules them over either a historical window or a live
wall-clock stream, and hands the resulting envelopes to a writer. An
in-memory writer ships here; the **ClickHouse sink** (OTel-exporter schema,
encoders, `ClickHouseWriter`, and insert clients) lives in
[`@noemata/clickhouse`](../clickhouse) under `shared/otel`. Every "random"
choice is driven by a seeded, deterministic RNG, so a given seed always
produces the same data.

## Concepts

- **Mimesis instance** — the entry point. Holds a seeded RNG and mints
  `ResourceBuilder`s. `mimesis({ seed })` makes runs reproducible.
- **Builders** — fluent constructors for OTLP entities: resource → scope →
  span / log / metric points. Each builder's `.serialize()` produces one or
  more **envelopes**.
- **Envelopes** — the tagged unit of output (`{ trace }`, `{ log }`,
  `{ sum }`, `{ gauge }`, `{ histogram }`, `{ expHistogram }`,
  `{ summary }`). Type guards (`isTrace`, `isLog`, …) discriminate them.
- **Schedules** — `timerange(from, to)` for bounded historical backfill,
  `live()` for unbounded wall-clock-paced emission. Both yield a
  `TickStream` carrying an interval and a rate.
- **Writers** — consume an `(Async)Iterable<Envelope>` to completion (or
  until an `AbortSignal` fires). `InMemoryWriter` collects in memory; the
  `Writer` interface is the boundary, and `@noemata/clickhouse` implements it
  as `ClickHouseWriter`.
- **Scenarios** — pre-built, named generators (`simple_trace`,
  `service_topology`, …) that bundle a topology and emission logic, runnable
  in live or historical mode via `runScenario`.

The package root (`@noemata/mimesis`) is the only entry point.

## Usage

### Build and collect a trace

```typescript
import { mimesis, timerange, InMemoryWriter, isTrace } from '@noemata/mimesis';
import { ATTR_SERVICE_NAME, ATTR_HTTP_REQUEST_METHOD } from '@opentelemetry/semantic-conventions';

const m = mimesis({ seed: 0 });

// resource → scope, reused across every span it builds
const flask = m
  .resource({ [ATTR_SERVICE_NAME]: 'orders' })
  .scope({ name: 'opentelemetry.instrumentation.flask' });

// 60s window, a tick every 30s, 2 requests per tick
const events = timerange(Date.now() - 60_000, Date.now())
  .interval('30s')
  .rate(2)
  .generator((ts) =>
    flask
      .span({ name: 'GET /orders', kind: 'server' })
      .start(ts)
      .duration(50)
      .attributes({ [ATTR_HTTP_REQUEST_METHOD]: 'GET' })
      .ok()
      .serialize(),
  );

const writer = new InMemoryWriter();
await writer.write(events);

const traces = writer.envelopes.filter(isTrace);
```

`interval` and `rate` are independent: `.interval('1m').rate(60)` fires the
generator 60 times per minute-aligned bucket. A generator may return a single
envelope, an array, or any (a)sync iterable — outputs are flattened into one
stream.

### Parent/child spans

`SpanBuilder.children(...)` nests spans; serialization assigns one trace ID at
the root and threads parent span IDs down the tree.

```typescript
flask
  .span({ name: 'parent', kind: 'server' })
  .start(ts)
  .duration(20)
  .children(
    flask
      .span({ name: 'child', kind: 'internal' })
      .start(ts + 5)
      .duration(10)
      .ok(),
  )
  .ok()
  .serialize(); // → [parent envelope, child envelope]
```

### Merging streams

```typescript
import { merge } from '@noemata/mimesis';

await writer.write(merge(ordersStream, cartStream));
```

### Scenarios

Scenarios bundle a topology and emission logic behind a single function that
runs identically live or historically:

```typescript
import { runScenario, serviceTopology, InMemoryWriter } from '@noemata/mimesis';

// historical backfill
const past = runScenario(serviceTopology.run, {
  mode: { from: Date.now() - 3_600_000, to: Date.now() },
  seed: 42,
});
await new InMemoryWriter().write(past);

// live until aborted
const ac = new AbortController();
const liveStream = runScenario(serviceTopology.run, { mode: { live: true }, signal: ac.signal });
```

Built-ins are registered in `SCENARIOS`:

| Scenario           | Description                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `simple_trace`     | Single Python service serving HTTP requests, ~5% error rate, mix of fast/slow routes.              |
| `service_topology` | Four-service chain (frontend → cart → orders → inventory) emitting parent-child spans, polyglot.   |
| `mixed_signals`    | One Python service emitting traces, logs, and metrics (counter + histogram) in lockstep.           |
| `noisy_neighbor`   | Periodic latency + error spikes: every 5 min a 1-min degraded window. For demos and alert testing. |

## Persisting to ClickHouse

The envelopes Mimesis produces are written to ClickHouse by the OTel sink in
`@noemata/clickhouse` (`shared/otel`), which provides the `RowBinary` encoders
and `ClickHouseWriter`. The `@opentelemetry` pack declares the tables:

```typescript
import { ClickHouseWriter } from '@noemata/clickhouse/shared/otel/writer.ts';
import { clickhouseFetchInsertClient } from '@noemata/clickhouse/shared/otel/fetch_client.ts';

const client = clickhouseFetchInsertClient({ url: 'http://localhost:8123' });
const writer = new ClickHouseWriter({ client, database: 'otel' });
await writer.write(events);
```

Node and browser `@clickhouse/client` adapters are available at
`@noemata/clickhouse/otel/insert_client.ts` and
`@noemata/clickhouse/browser/otel/insert_client.ts`. The
`runOtelSinkContractTests` round-trip suite lives under
`@noemata/clickhouse/shared/otel`.

## Development

```bash
pnpm test:run packages/mimesis/*   # unit tests
```
