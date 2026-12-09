# OTel ClickHouse sink

Persists OpenTelemetry signals into ClickHouse using the same table layout as
the OpenTelemetry Collector Contrib ClickHouse exporter. It consumes the
`Envelope` stream produced by [`@noemata/mimesis`](../../../../mimesis) (or any
other source of OTLP envelopes) and writes it over the ClickHouse `RowBinary`
protocol.

## Layout

| Path                         | Contents                                                          |
| ---------------------------- | ----------------------------------------------------------------- |
| `client.ts`                  | `InsertClient` — the minimal insert surface the writer needs      |
| `writer.ts`                  | `ClickHouseWriter` — routes envelopes per table, batches, flushes |
| `row_binary.ts`, `binary.ts` | `RowBinaryWithNamesAndTypes` column encoding primitives           |
| `encoders/`                  | Per-signal column definitions (traces, logs, sum/gauge/…)         |
| `labels.ts`                  | Shared OTLP → ClickHouse value mappings (span kind, status, …)    |
| `table_names.ts`             | `TABLE_NAMES` — the exporter's default table names                |
| `fetch_client.ts`            | Dependency-free `InsertClient` over `fetch`                       |
| `testing/`                   | `runOtelSinkContractTests` — the cross-database round-trip suite  |

The Node and browser `@clickhouse/client` adapters live alongside, under
`../../server/otel/insert_client.ts` and `../../browser/otel/insert_client.ts`.

## Usage

```typescript
import { ClickHouseWriter } from '@noemata/clickhouse/shared/otel/writer.ts';
import { clickhouseFetchInsertClient } from '@noemata/clickhouse/shared/otel/fetch_client.ts';

const client = clickhouseFetchInsertClient({ url: 'http://localhost:8123' });
const writer = new ClickHouseWriter({ client, database: 'otel' });
await writer.write(envelopes); // envelopes: AsyncIterable<Envelope> from @noemata/mimesis
```

The tables must exist before the first insert. The writer sends
`RowBinaryWithNamesAndTypes` with `input_format_with_types_use_header = 0`, so
each encoder's column type must have the byte width of the destination column.

## Table layout

The `@opentelemetry` pack declares the seven tables as `table` entries in
`packages/integrations/opentelemetry/frames/**/tables.resources.json`, with the
layout that the exporter creates since collector 0.157.0: `TimeUnix` and
`StartTimeUnix` of the metric tables are `DateTime`. Publication creates the
tables from those entries. Table names match the exporter's defaults
(`otel_traces`, `otel_logs`, `otel_metrics_{sum,gauge,histogram,exponential_histogram,summary}`).

Tests and benchmarks create the tables from the same entries with
`createCollectorTables` (`../testing/collector_tables.ts`), which renders the
`CREATE TABLE` statement that publication renders.

## Testing

`runOtelSinkContractTests({ create })` is a reusable contract suite (modeled on
`runVersionControlContractTests`): it round-trips one envelope per signal
through the supplied `Writer` and reads the persisted row back to assert the
wire mapping. A database provides a `create()` factory that yields a ready
`{ writer, selectOne, dispose }` context. The chDB/docker-backed implementation
lives in `../../server/otel/otel_sink_round_trip.integration.test.ts`.
