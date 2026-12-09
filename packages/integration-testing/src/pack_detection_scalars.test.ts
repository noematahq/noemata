import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface ViewDefinition {
  imports?: Record<string, { with?: Record<string, unknown> }>;
  tables?: Record<
    string,
    {
      table?: { with?: Record<string, unknown> };
      timeseries?: { with?: Record<string, unknown> };
    }
  >;
}

function readView(path: string): ViewDefinition {
  const file = JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as {
    view: ViewDefinition;
  };
  return file.view;
}

function tableScalars(view: ViewDefinition, table: string): Record<string, unknown> {
  const definition = view.tables?.[table];
  return definition?.table?.with ?? definition?.timeseries?.with ?? {};
}

describe('pack detection scalars', () => {
  it('exposes OpenTelemetry version, runtime, host, image, and resource fields', () => {
    const root = '../../integrations/opentelemetry/frames/views';
    const traces = readView(`${root}/traces.frame.json`);
    const logs = readView(`${root}/logs.frame.json`);
    const metricsSum = readView(`${root}/metrics_sum.frame.json`);
    const metricsGauge = readView(`${root}/metrics_gauge.frame.json`);
    const metricsHistogram = readView(`${root}/metrics_histogram.frame.json`);
    const hosts = readView(`${root}/hosts.frame.json`);

    expect(tableScalars(traces, 'traces')).toMatchObject({
      OsVersion: "ResourceAttributes['os.version']",
      ProcessRuntimeName: "ResourceAttributes['process.runtime.name']",
      ProcessRuntimeVersion: "ResourceAttributes['process.runtime.version']",
      TelemetrySdkVersion: "ResourceAttributes['telemetry.sdk.version']",
    });
    expect(tableScalars(logs, 'logs')).toMatchObject({
      ProcessRuntimeName: "ResourceAttributes['process.runtime.name']",
      ProcessRuntimeVersion: "ResourceAttributes['process.runtime.version']",
      TelemetrySdkVersion: "ResourceAttributes['telemetry.sdk.version']",
    });
    for (const view of [metricsSum, metricsGauge, metricsHistogram]) {
      const table = Object.keys(view.tables ?? {})[0];
      expect(tableScalars(view, table)).toMatchObject({
        ProcessRuntimeName: "ResourceAttributes['process.runtime.name']",
        ProcessRuntimeVersion: "ResourceAttributes['process.runtime.version']",
      });
    }
    expect(tableScalars(metricsGauge, 'metrics_gauge')).toMatchObject({
      ContainerImage: "ResourceAttributes['container.image.name']",
      ContainerImageTag: {
        value: { expression: "ResourceAttributes['container.image.tag']", title: 'Image tag' },
      },
    });
    expect(tableScalars(hosts, 'hostmetrics')).toMatchObject({
      MemTotalBytes: {
        level: {
          combine: 'sum',
          value: 'Value',
          where:
            "MetricName = 'system.memory.usage' AND MemoryState NOT IN ('slab_reclaimable', 'slab_unreclaimable')",
        },
      },
      OsVersion: "ResourceAttributes['os.version']",
    });
    expect(tableScalars(traces, 'resource_fetches')).toMatchObject({
      ResourceSize: {
        value: {
          expression: "toUInt64OrNull(SpanAttributes['http.response_content_length'])",
        },
      },
    });
  });

  it('exposes the collector version on every collector signal view', () => {
    const root = '../../integrations/otel_collector/frames/views';
    for (const signal of ['metrics_sum', 'metrics_gauge', 'metrics_histogram', 'logs']) {
      const view = readView(`${root}/${signal}.frame.json`);
      expect(view.imports?.[`@opentelemetry/views/${signal}`]?.with).toMatchObject({
        CollectorVersion: "ResourceAttributes['service.version']",
      });
    }
  });

  it('exposes ClickHouse change and configuration fields', () => {
    const root = '../../integrations/clickhouse/frames/views';
    const queries = readView(`${root}/queries.frame.json`);
    const catalog = readView(`${root}/catalog.frame.json`);
    const parts = readView(`${root}/parts.frame.json`);

    expect(tableScalars(queries, 'queries')).toMatchObject({
      ServerRevision: { value: { expression: 'revision' } },
    });
    expect(tableScalars(catalog, 'tables')).toMatchObject({
      HasTtl: { value: { expression: "position(engine_full, ' TTL ') > 0" } },
    });
    expect(tableScalars(catalog, 'columns')).toMatchObject({
      ColumnsHash: {
        value: { expression: 'cityHash64(arraySort(groupArray(tuple(name, type))))' },
      },
    });
    expect(Object.keys(catalog.tables ?? {})).toContain('settings');
    expect(Object.keys(catalog.tables ?? {})).toContain('server_settings');
    expect(Object.keys(parts.tables ?? {})).toContain('detached_parts');
  });

  it('exposes Codex response pricing inputs and sandbox outcomes', () => {
    const view = readView('../../integrations/codex/frames/views/logs.frame.json');

    expect(tableScalars(view, 'native_events')).toMatchObject({
      InputTokens: "toUInt64OrNull(LogAttributes['input_token_count'])",
      CachedInputTokens: "toUInt64OrNull(LogAttributes['cached_token_count'])",
      CacheWriteTokens: "toUInt64OrNull(LogAttributes['cache_write_token_count'])",
      OutputTokens: "toUInt64OrNull(LogAttributes['output_token_count'])",
      ServiceTier: {
        value: {
          expression:
            "multiIf(LogAttributes['service_tier'] = '', 'standard', LogAttributes['service_tier'] = 'priority', 'fast', LogAttributes['service_tier'])",
        },
      },
    });
    expect(tableScalars(view, 'sandbox_outcomes')).toMatchObject({
      SandboxEscalationCount: "toUInt32(countIf(LogAttributes['outcome'] = 'escalated'))",
      SandboxOutcome: "LogAttributes['outcome']",
    });
  });
});
