import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type IntegrationContext, which } from '@noemata/integration-sdk';
import { readShippedIntegration } from '@noemata/integration-testing/shipped_manifest.ts';
import {
  makeTestContributeContext,
  requireDefinition,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import type * as SDKModule from '@noemata/integration-sdk';
import type { ClickHouseSettings } from './settings.ts';

vi.mock('@noemata/integration-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SDKModule>();
  return { ...actual, which: vi.fn() };
});

import definition from './index.ts';

const clickhouseIntegration = requireDefinition(definition);
const managedDatabase = {
  clickhouse: {
    hosts: 'http://127.0.0.1:8180',
    prometheusEndpoint: 'http://127.0.0.1:9420/metrics',
  },
};

describe.each<IntegrationContext['platform']>(['darwin', 'linux', 'win32'])(
  'clickhouseIntegration (%s)',
  (platform) => {
    let handle: TestContributeContextHandle<ClickHouseSettings>;

    beforeEach(() => {
      handle = makeTestContributeContext<ClickHouseSettings>({ platform });
      vi.mocked(which).mockResolvedValue(undefined);
    });
    afterEach(() => {
      handle.cleanup();
      vi.clearAllMocks();
    });

    it('is unavailable when no ClickHouse source is configured or detected', async () => {
      expect(await clickhouseIntegration.probe(handle.ctx)).toEqual({ available: false });
    });

    it('configures the managed endpoint before ClickHouse starts, without discovering other targets', async () => {
      const ctx = { ...handle.ctx, database: managedDatabase };
      const detection = await clickhouseIntegration.probe(ctx);
      const contribution = await clickhouseIntegration.contribute(detection, ctx);
      expect({ capabilities: detection.capabilities, collector: contribution.collector }).toEqual({
        capabilities: ['noemata-database', 'prometheus-endpoint'],
        collector: {
          receivers: {
            'prometheus/clickhouse': {
              config: {
                scrape_configs: [
                  {
                    job_name: 'clickhouse',
                    scrape_interval: '30s',
                    static_configs: [{ targets: ['127.0.0.1:9420'] }],
                    scheme: 'http',
                    metrics_path: '/metrics',
                    honor_labels: true,
                  },
                ],
              },
            },
          },
          pipelines: { metrics: { receivers: ['prometheus/clickhouse'] } },
        },
      });
    });

    it('does not scrape an external project database or duplicate its system.errors as logs', async () => {
      const ctx = { ...handle.ctx, database: { clickhouse: { hosts: 'http://ch.example:8123' } } };
      const detection = await clickhouseIntegration.probe(ctx);
      const contribution = await clickhouseIntegration.contribute(detection, ctx);
      expect({ available: detection.available, collector: contribution.collector }).toEqual({
        available: true,
        collector: { receivers: {}, pipelines: {} },
      });
    });

    it('allows a collector to explicitly own an external metrics endpoint', async () => {
      const ctx = {
        ...handle.ctx,
        database: { clickhouse: { hosts: 'https://ch.example:8443' } },
        settings: { prometheus: { endpoint: 'https://metrics.example:9443/custom/metrics' } },
      };
      const contribution = await clickhouseIntegration.contribute(
        await clickhouseIntegration.probe(ctx),
        ctx,
      );
      expect(contribution.collector?.receivers).toEqual({
        'prometheus/clickhouse': {
          config: {
            scrape_configs: [
              {
                job_name: 'clickhouse',
                scrape_interval: '30s',
                static_configs: [{ targets: ['metrics.example:9443'] }],
                scheme: 'https',
                metrics_path: '/custom/metrics',
                honor_labels: true,
              },
            ],
          },
        },
      });
    });

    it('scrapes the ClickHouse Cloud Prometheus API with query parameters and basic auth', async () => {
      const ctx = {
        ...handle.ctx,
        database: { clickhouse: { hosts: 'https://abc123.eu-west-1.aws.clickhouse.cloud:8443' } },
        settings: {
          prometheus: {
            endpoint:
              'https://api.clickhouse.cloud/v1/organizations/org-1/services/svc-1/prometheus?filtered_metrics=true',
            basic_auth: true,
          },
        },
      };
      const contribution = await clickhouseIntegration.contribute(
        await clickhouseIntegration.probe(ctx),
        ctx,
      );
      expect({
        receivers: contribution.collector?.receivers,
        notes: contribution.notes,
      }).toEqual({
        receivers: {
          'prometheus/clickhouse': {
            config: {
              scrape_configs: [
                {
                  job_name: 'clickhouse',
                  scrape_interval: '30s',
                  static_configs: [{ targets: ['api.clickhouse.cloud'] }],
                  scheme: 'https',
                  metrics_path: '/v1/organizations/org-1/services/svc-1/prometheus',
                  honor_labels: true,
                  params: { filtered_metrics: ['true'] },
                  basic_auth: {
                    username: '${env:CLICKHOUSE_PROMETHEUS_USERNAME}',
                    password: '${env:CLICKHOUSE_PROMETHEUS_PASSWORD}',
                  },
                },
              ],
            },
          },
        },
        notes: [
          'Set CLICKHOUSE_PROMETHEUS_USERNAME and CLICKHOUSE_PROMETHEUS_PASSWORD in the collector environment, such as the project .env. For the ClickHouse Cloud Prometheus API, use an API key ID and secret.',
        ],
      });
    });

    it('disables managed scraping when another collector owns it', async () => {
      const ctx = {
        ...handle.ctx,
        database: managedDatabase,
        settings: { prometheus: false as const },
      };
      const contribution = await clickhouseIntegration.contribute(
        await clickhouseIntegration.probe(ctx),
        ctx,
      );
      expect(contribution.collector).toEqual({ receivers: {}, pipelines: {} });
    });

    it('keeps standalone error collection without implicitly scraping localhost', async () => {
      vi.mocked(which).mockResolvedValue('/usr/bin/clickhouse-client');
      const detection = await clickhouseIntegration.probe(handle.ctx);
      const contribution = await clickhouseIntegration.contribute(detection, handle.ctx);
      expect(detection.capabilities).toEqual(['clickhouse-client']);
      expect(Object.keys(contribution.collector?.receivers ?? {})).toEqual(['sqlquery/clickhouse']);
      expect(contribution.collector?.receivers?.['sqlquery/clickhouse']).toMatchObject({
        datasource:
          'clickhouse://${env:CLICKHOUSE_USERNAME}:${env:CLICKHOUSE_PASSWORD}@localhost:9000?dial_timeout=2s',
      });
    });

    it('ships its frame pack and collection settings through the manifest', async () => {
      const { manifest } = await readShippedIntegration('clickhouse');
      expect({ frames: manifest.frames, settings: manifest.settings }).toEqual({
        frames: './clickhouse/frames',
        settings: './clickhouse/settings.schema.json',
      });
      expect(existsSync(path.resolve(import.meta.dirname, '../frames'))).toBe(true);
    });
  },
);
