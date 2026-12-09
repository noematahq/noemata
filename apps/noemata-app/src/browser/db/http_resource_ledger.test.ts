import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_TABLE_LEDGER,
  serializeTableLedger,
  type TableLedger,
} from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { httpResourceLedger } from './http_resource_ledger.ts';

const LEDGER: TableLedger = {
  resources: [
    {
      index: {
        source: 'otel_logs',
        name: '__nm_pod',
        declaration: '@frames/acceleration/otel.resources.json#pod',
        frameId: '@opentelemetry/views/logs',
        createdAtMs: 0,
        retiredAtMs: 1,
        retainUntilMs: 2,
        expression: '__nm_785a2d24',
        type: 'bloom_filter(0.01)',
        materializedAtMs: 0,
      },
    },
  ],
};

describe('httpResourceLedger', () => {
  it('reads the ledgers of every table of one read in one request, in order', async () => {
    const post = vi.fn(async (_path: string, options: { json: { tables: string[] } }) => ({
      data: {
        ledgers: options.json.tables.map((table) =>
          serializeTableLedger(table === 'otel_logs' ? LEDGER : EMPTY_TABLE_LEDGER),
        ),
      },
    }));
    const ledgers = await httpResourceLedger({ post } as unknown as APIClient).read(
      ['otel_logs', 'otel_traces'],
      new AbortController().signal,
    );
    expect({
      ledgers,
      requests: post.mock.calls.map(([path, { json }]) => ({ path, tables: json.tables })),
    }).toEqual({
      ledgers: [LEDGER, EMPTY_TABLE_LEDGER],
      requests: [
        { path: '/internal/deployment/resource_ledger', tables: ['otel_logs', 'otel_traces'] },
      ],
    });
  });
});
