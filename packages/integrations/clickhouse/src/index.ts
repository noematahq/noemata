import {
  type ContributeContext,
  defineIntegration,
  type ProbeResult,
  which,
} from '@noemata/integration-sdk';
import type { ClickHouseSettings } from './settings.ts';

const DEFAULT_HTTP_ENDPOINT = 'http://localhost:8123';
const PROMETHEUS_USERNAME_ENV = 'CLICKHOUSE_PROMETHEUS_USERNAME';
const PROMETHEUS_PASSWORD_ENV = 'CLICKHOUSE_PROMETHEUS_PASSWORD';

interface ClickHouseMeta {
  binaryPath?: string;
  httpEndpoint: string;
  prometheusEndpoint?: string;
  isProjectDatabase: boolean;
}

/**
 * Collects metrics from ClickHouse's Prometheus endpoint and `system.errors`
 * from a separate ClickHouse instance. The frames query other `system.*`
 * tables directly when ClickHouse is the project's database.
 */
export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<ClickHouseMeta>> {
    const binaryPath = await which('clickhouse-client');
    const prometheusEndpoint = ctx.database?.clickhouse.prometheusEndpoint;

    const projectDatabaseHosts = ctx.database?.clickhouse?.hosts;
    const isProjectDatabase = projectDatabaseHosts !== undefined;

    if (!binaryPath && !isProjectDatabase) {
      return { available: false };
    }

    const capabilities: string[] = [];
    if (isProjectDatabase) {
      capabilities.push('noemata-database');
    }
    if (binaryPath) {
      capabilities.push('clickhouse-client');
    }
    if (prometheusEndpoint) {
      capabilities.push('prometheus-endpoint');
    }

    const detail = [
      isProjectDatabase ? `noemata database at ${projectDatabaseHosts}` : undefined,
      binaryPath ? `binary at ${binaryPath}` : undefined,
      prometheusEndpoint ? `managed prometheus at ${prometheusEndpoint}` : undefined,
    ]
      .filter(Boolean)
      .join(', ');

    return {
      available: true,
      capabilities,
      detail,
      meta: {
        binaryPath,
        httpEndpoint: projectDatabaseHosts ?? DEFAULT_HTTP_ENDPOINT,
        prometheusEndpoint,
        isProjectDatabase,
      },
    };
  },

  contribute(probe, ctx: ContributeContext<ClickHouseSettings>) {
    const meta: ClickHouseMeta = probe.meta ?? {
      httpEndpoint: DEFAULT_HTTP_ENDPOINT,
      isProjectDatabase: false,
    };

    const prometheusTarget =
      ctx.settings.prometheus === false
        ? undefined
        : (ctx.settings.prometheus ??
          (meta.prometheusEndpoint ? { endpoint: meta.prometheusEndpoint } : undefined));
    const receivers: Record<string, unknown> = {};
    const pipelines: {
      metrics?: { receivers?: string[] };
      logs?: { receivers?: string[] };
    } = {};

    // Frames read `system.errors` directly when ClickHouse is the project
    // database. Add the receiver for separate instances.
    if (!meta.isProjectDatabase) {
      receivers['sqlquery/clickhouse'] = {
        driver: 'clickhouse',
        // The ClickHouse driver uses the native protocol on port 9000.
        datasource:
          'clickhouse://${env:CLICKHOUSE_USERNAME}:${env:CLICKHOUSE_PASSWORD}@' +
          meta.httpEndpoint.replace(/^https?:\/\//, '').replace(/:8123\b/, ':9000') +
          '?dial_timeout=2s',
        collection_interval: '60s',
        queries: [
          {
            sql: 'SELECT code, name, value, last_error_time, last_error_message FROM system.errors WHERE value > 0',
            logs: [
              {
                body_column: 'last_error_message',
                attribute_columns: ['code', 'name', 'value', 'last_error_time'],
              },
            ],
          },
        ],
      };
      pipelines.logs = { receivers: ['sqlquery/clickhouse'] };
    }

    if (prometheusTarget) {
      const endpoint = new URL(prometheusTarget.endpoint);
      const params = scrapeParams(endpoint.searchParams);
      receivers['prometheus/clickhouse'] = {
        config: {
          scrape_configs: [
            {
              job_name: 'clickhouse',
              scrape_interval: '30s',
              static_configs: [
                {
                  targets: [endpoint.host],
                },
              ],
              scheme: endpoint.protocol.slice(0, -1),
              metrics_path: endpoint.pathname || '/metrics',
              // The ClickHouse Cloud Prometheus API requires `honor_labels` to
              // keep its `instance` label. A self-hosted endpoint emits no
              // `job` or `instance` labels, so the setting has no effect there.
              honor_labels: true,
              ...(params ? { params } : {}),
              ...(prometheusTarget.basic_auth
                ? {
                    basic_auth: {
                      username: `\${env:${PROMETHEUS_USERNAME_ENV}}`,
                      password: `\${env:${PROMETHEUS_PASSWORD_ENV}}`,
                    },
                  }
                : {}),
            },
          ],
        },
      };
      pipelines.metrics = { receivers: ['prometheus/clickhouse'] };
    }

    // TODO(integration-service-config): distribute the span_log to otel_traces
    // materialized view as managed ClickHouse configuration. The demo manifest
    // currently defines it. ClickHouse startup skips the view until
    // `otel_traces` exists. Skipped startup queries are not retried until
    // restart. Run view creation after the table is created: by the first
    // publication when the deployment owns the collector's tables
    // (`collect.schema`), and by the collector's exporter otherwise.
    const notes: string[] = [];
    if (!prometheusTarget && ctx.settings.prometheus !== false) {
      notes.push(
        'External ClickHouse metrics are collected by the deployment owner. To make this collector the sole scraper, set integrations.installed.clickhouse.prometheus.endpoint to its metrics URL.',
      );
    }
    if (prometheusTarget?.basic_auth) {
      notes.push(
        `Set ${PROMETHEUS_USERNAME_ENV} and ${PROMETHEUS_PASSWORD_ENV} in the collector environment, such as the project .env. For the ClickHouse Cloud Prometheus API, use an API key ID and secret.`,
      );
    }
    if (!meta.isProjectDatabase) {
      notes.push(
        'Set CLICKHOUSE_USERNAME and CLICKHOUSE_PASSWORD in the collector environment. The sqlquery receiver reads from system.errors; grant the monitoring user SELECT on system.* (or the readonly profile).',
      );
    }

    return {
      collector: { receivers, pipelines },
      notes,
    };
  },
});

/**
 * Converts URL query parameters to the Prometheus scrape config format.
 * Returns undefined when the URL has no query parameters.
 */
function scrapeParams(search: URLSearchParams): Record<string, string[]> | undefined {
  const params: Record<string, string[]> = {};
  for (const [name, value] of search) {
    (params[name] ??= []).push(value);
  }
  return Object.keys(params).length > 0 ? params : undefined;
}
