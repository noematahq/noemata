# @noemata/telemetry

OpenTelemetry instrumentation for Noemata: logging, tracing, and metrics.

## Responsibilities and boundaries

- Own telemetry configuration types, schemas, defaults, environment constants, and resolution of supplied configuration layers.
- Initialize browser and server SDKs, exporters, logger providers, instrumentation, and graceful shutdown.
- Provide shared span, metric, logging, resource-attribute, and semantic-convention helpers.

`resolveServerTelemetryConfig` accepts parsed file and environment layers. It applies telemetry defaults, selects the launch-mode environment, and merges those layers against the telemetry schema. Configuration discovery, file reads, and environment parsing belong in [app-config](../app-config/README.md). Command arguments, logging flags, readiness, and process startup composition belong in [app-bootstrap](../app-bootstrap/README.md).

Keep application config schemas, API contracts, database clients, and deployment operations with their domain owners. Telemetry depends on generic utilities in `std` and `tinyschema`; it has no dependency on `app-config`, `app-bootstrap`, `specs`, `workspace`, or `dev-cli`.

## Concepts

### Signals

The package initializes three telemetry signals:

- **Tracing** — distributed traces via `@opentelemetry/sdk-node` (server) and `@opentelemetry/sdk-trace-web` (browser), exported over OTLP
- **Logging** — `pino`-based logging on the server. The browser uses a lightweight OTel-native logger with `ConsoleLogRecordExporter`.
- **Metrics** — HTTP, event loop and GC metrics via OTel auto-instrumentation on the server, plus core web vitals (LCP/FCP/TTFB/CLS/INP), SPA navigation, and frame-render timings in the browser. Application code records custom metrics through the `getMeter` helper. Exported over OTLP.

The `profiling` config field is reserved; initialization does not install a profiling SDK.

### Export paths

| Import path                                                           | Description                                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `@noemata/telemetry`                                                  | Shared types, schemas, `withActiveSpan`                                     |
| `@noemata/telemetry/logger`                                           | Logger types and the silent logger, with no OTel SDK dependency.            |
| `@noemata/telemetry/server`                                           | Server initialization, shutdown, and logger providers.                      |
| `@noemata/telemetry/browser`                                          | Browser init + browser logger provider                                      |
| `@noemata/telemetry/server/config/resolve_server_telemetry_config.ts` | Resolve parsed telemetry layers and import telemetry environment constants. |

## Usage

### Server

```typescript
import { BufferedLogger, initServerTelemetry, onShutdown } from '@noemata/telemetry/server';
import { getNoemataConfigSources } from '@noemata/app-config/config_files.ts';
import { loadConfig } from '@noemata/app-config/load/load.ts';

// 1. Create a buffered logger for use during config loading
const bufferedLogger = new BufferedLogger();

// 2. Load config (logger.trace/debug/info… calls are queued)
const config = await loadConfig({ sources: getNoemataConfigSources(), logger: bufferedLogger });

// 3. Initialize telemetry (merges config.server overrides, creates logger)
const telemetry = await initServerTelemetry(config.telemetry);
bufferedLogger.attach(telemetry.logger); // replay + proxy

// 4. Register graceful shutdown
onShutdown(() => telemetry.shutdown());
```

### Browser

```typescript
import { initBrowserTelemetry } from '@noemata/telemetry/browser';
import { readBootstrapData } from './bootstrap/read_bootstrap_data.ts';

// Read config injected by the server into the HTML shell
const bootstrap = readBootstrapData();

// Merges config.browser overrides, starts tracing + OTel logging
initBrowserTelemetry(bootstrap.telemetry);
```

### Tracing

```typescript
import { withActiveSpan } from '@noemata/telemetry';

// Promise
const data = await withActiveSpan('fetchData', async (span) => {
  span.setAttribute('url', url);
  return fetch(url);
});

// Observable
const obs$ = withActiveSpan('stream', (span) => {
  return someObservable$; // span ends on complete/error
});

// Sync
const result = withActiveSpan('compute', (span) => {
  return expensiveCalculation();
});

// Pass a per-subsystem instrumentation scope
const rows = await withActiveSpan('SELECT', { scope: '@noemata/clickhouse' }, () =>
  engine.query(q),
);
```

Exceptions are recorded once via the Logs API as an error unwinds through
nested `withActiveSpan` calls (deduplicated per error instance), and are
emitted even when the trace is sampled out.

To enrich the ambient (e.g. auto-instrumented HTTP) span without starting
a new one:

```typescript
import { addSpanAttributes } from '@noemata/telemetry';

addSpanAttributes({ 'noemata.tenant.id': tenantId, 'noemata.frame_id': frameId });
```

Attribute keys live in `@noemata/telemetry/semconv`.

### Metrics

`getMeter(scope)` returns a small façade over the OTel metrics API.
Instruments are created lazily and memoized per `(scope, name)`, so it is
safe to record before the SDK is initialized (no-op) and to call from
module scope.

```typescript
import { getMeter } from '@noemata/telemetry';

const meter = getMeter('@noemata/clickhouse');
const duration = meter.histogram('db.client.operation.duration', { unit: 's' });

duration.record(elapsedSeconds, { 'db.system.name': 'clickhouse', 'db.operation.name': 'SELECT' });
```

Keep metric attributes low-cardinality — never put identifiers or
statement text on a metric (those belong on spans).

## Configuration

All telemetry configuration types and validation schemas are defined in
this package (`telemetryConfigSchema`) and re-used by `@noemata/specs`.

```yaml
telemetry:
  enabled: true

  # OTLP collector(s) — single string or array
  collector:
    hosts:
      - http://localhost:4318
    protocol: http/protobuf # grpc | http/protobuf | http/json

  # Resource attributes (merged with sensible defaults)
  attributes:
    deployment.environment.name: dev

  tracing:
    enabled: true
    sampler:
      parent_based:
        root:
          trace_id_ratio:
            ratio: 1.0
    processor:
      max_queue_size: 2048
      max_export_batch_size: 512
      scheduled_delay_millis: 5000
    # How SQL is captured on db spans. `parameterized` (default) keeps
    # bound params as placeholders; `full` inlines values; `none` omits
    # the statement text. Truncated to `max_length` characters.
    statement:
      mode: parameterized
      max_length: 2048

  logging:
    enabled: true
    level: info

  metrics:
    enabled: true
    export_interval_millis: 60000

  # Environment-specific overrides (same shape, merged at init)
  server:
    attributes:
      service.name: my-custom-server

  browser:
    logging:
      level: warn
```

### Resource attributes

Default resource attributes are set automatically and can be overridden
via `attributes`:

| Attribute           | Server default   | Browser default  |
| ------------------- | ---------------- | ---------------- |
| `service.name`      | `noemata-server` | `noemata-client` |
| `service.namespace` | `noemata`        | `noemata`        |

### Config merging

The `server` and `browser` keys provide environment-specific overrides.
When `initServerTelemetry` runs, `config.server` is merged into the base
config (override wins). Similarly, `initBrowserTelemetry` merges
`config.browser`. Objects are merged recursively; scalars from the
override replace the base value.

### Bootstrap data

The telemetry config is passed to the browser via a `BootstrapData` JSON
object injected into the HTML `<head>` by a Fastify `onSend` hook. The
browser reads it synchronously from `window.__NOEMATA__` before any
React code runs, ensuring telemetry is active for the full page load.

### Environment variables

Standard OTel environment variables are respected as fallbacks:

| Variable                      | Purpose                                 |
| ----------------------------- | --------------------------------------- |
| `OTEL_SERVICE_NAME`           | Service name resource attribute         |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Default endpoint (overridden by config) |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | Default protocol (overridden by config) |
| `OTEL_TRACES_SAMPLER`         | Sampler type (overridden by config)     |
