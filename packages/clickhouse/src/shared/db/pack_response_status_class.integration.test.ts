import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

it('assigns non-empty response classes even when protocol status attributes are absent', async () => {
  const definition = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/opentelemetry/frames/views/traces.frame.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    view: {
      tables: {
        traces: { table: { with: { ResponseStatusClass: { value: { expression: string } } } } };
      };
    };
  };
  const expression = definition.view.tables.traces.table.with.ResponseStatusClass.value.expression;
  const response = await client.query({
    query: `SELECT ${expression} AS Class FROM values('HttpStatusCode Nullable(Int32), GrpcStatusCode Nullable(Int32), StatusCode String',
      (500, NULL, ''), (200, 1, 'Error'), (NULL, NULL, 'Error'),
      (NULL, NULL, 'Ok'), (NULL, NULL, ''), (NULL, NULL, 'unknown'),
      (NULL, 0, ''), (NULL, 1, ''), (NULL, 16, ''), (NULL, 17, ''), (NULL, -1, ''))`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual(
    [
      '5xx',
      '2xx',
      'Error',
      'Ok',
      'Unset',
      'Unset',
      'OK',
      'CANCELLED',
      'UNAUTHENTICATED',
      'code 17',
      'code -1',
    ].map((Class) => ({ Class })),
  );
});

it('counts a gRPC status as an error by span kind', async () => {
  const definition = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/integrations/opentelemetry/frames/views/traces.frame.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { view: { tables: { traces: { table: { with: { IsError: string } } } } } };
  const expression = definition.view.tables.traces.table.with.IsError;
  const response = await client.query({
    query: `SELECT Label, ifNull(${expression}, 0) AS IsError FROM values('Label String, IsServerSpan Bool, HttpStatusCode Nullable(Int32), GrpcStatusCode Nullable(Int32), StatusCode String',
      ('server NOT_FOUND', true, NULL, 5, 'Unset'), ('server CANCELLED', true, NULL, 1, 'Unset'),
      ('server UNKNOWN', true, NULL, 2, 'Unset'), ('server DEADLINE_EXCEEDED', true, NULL, 4, 'Unset'),
      ('server UNIMPLEMENTED', true, NULL, 12, 'Unset'), ('server INTERNAL', true, NULL, 13, 'Unset'),
      ('server UNAVAILABLE', true, NULL, 14, 'Unset'), ('server DATA_LOSS', true, NULL, 15, 'Unset'),
      ('server NOT_FOUND with error status', true, NULL, 5, 'Error'), ('server OK', true, NULL, 0, 'Unset'),
      ('client NOT_FOUND', false, NULL, 5, 'Unset'), ('client OK', false, NULL, 0, 'Unset'),
      ('server HTTP 503', true, 503, NULL, 'Unset'), ('server HTTP 404', true, 404, NULL, 'Unset'),
      ('no protocol status', false, NULL, NULL, 'Unset'))`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const rows = (await response.json()) as { Label: string; IsError: number | boolean }[];
  expect(Object.fromEntries(rows.map((row) => [row.Label, Boolean(row.IsError)]))).toEqual({
    'server NOT_FOUND': false,
    'server CANCELLED': false,
    'server UNKNOWN': true,
    'server DEADLINE_EXCEEDED': true,
    'server UNIMPLEMENTED': true,
    'server INTERNAL': true,
    'server UNAVAILABLE': true,
    'server DATA_LOSS': true,
    'server NOT_FOUND with error status': true,
    'server OK': false,
    'client NOT_FOUND': true,
    'client OK': false,
    'server HTTP 503': true,
    'server HTTP 404': false,
    'no protocol status': false,
  });
});
