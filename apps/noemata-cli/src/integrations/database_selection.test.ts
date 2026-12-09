import { expect, it } from 'vitest';
import { integrationDatabaseSelection } from './database_selection.ts';

it('resolves the metrics endpoint from the same worktree ports as the managed server', () => {
  expect(integrationDatabaseSelection({ clickhouse: { binary: {} } }, 17)).toEqual({
    clickhouse: {
      hosts: 'http://127.0.0.1:8140',
      prometheusEndpoint: 'http://127.0.0.1:9380/metrics',
    },
  });
  expect(
    integrationDatabaseSelection(
      { clickhouse: { binary: { http_port: 8124, prometheus_port: 9555 } } },
      17,
    ),
  ).toEqual({
    clickhouse: {
      hosts: 'http://127.0.0.1:8124',
      prometheusEndpoint: 'http://127.0.0.1:9555/metrics',
    },
  });
});

it('leaves external database scraping to its deployment owner, including localhost tunnels', () => {
  expect(
    integrationDatabaseSelection(
      { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
      17,
    ),
  ).toEqual({
    clickhouse: { hosts: 'http://localhost:8123' },
  });
});
