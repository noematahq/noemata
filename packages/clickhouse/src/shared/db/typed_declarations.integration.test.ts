import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import { createTestClient } from '../testing/test_client.ts';
import { uniqueTestPrefix } from '../testing/unique_test_prefix.ts';
import { parameterizedRelationOf } from '../testing/clickhouse_view_fixtures.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { typedDeclarations } from './typed_declarations.ts';

let client: ClickHouseClientLike;
let table = '';
const lifetime = new AbortController();

beforeAll(async () => {
  client = createTestClient();
  table = `${uniqueTestPrefix('typed')}_spans`;
  await client.command({
    query: `CREATE TABLE ${table} (
      Timestamp DateTime64(9), ServiceName LowCardinality(String), StatusCode LowCardinality(String),
      SpanAttributes Map(LowCardinality(String), String)
    ) ENGINE = MergeTree ORDER BY Timestamp`,
    abort_signal: lifetime.signal,
  });
});

afterAll(async () => {
  await client.command({ query: `DROP TABLE IF EXISTS ${table}`, abort_signal: lifetime.signal });
  lifetime.abort();
  await client.close();
});

function column(key: string, expression: string, type?: string): DeclaredResource {
  return {
    name: `@frames/spans/acceleration.resources.json#${key}`,
    table: 'spans#spans',
    async: false,
    frameId: 'spans',
    resource: { column: { expression, ...(type === undefined ? {} : { type }) } },
  };
}

describe('typedDeclarations', () => {
  it('gives each untyped stored column the type ClickHouse gives its expression', async () => {
    const typed = await typedDeclarations(
      table,
      [
        column('session', "SpanAttributes['session.id']"),
        column('service', 'lower(ServiceName)'),
        column('failed', "StatusCode = 'Error'"),
        column('peer', "nullIf(SpanAttributes['peer.service'], '')"),
        column('hour', "toStartOfHour(Timestamp, 'UTC')", 'DateTime'),
      ],
      async <T>(query: QueryObject) => {
        const response = await client.query({
          query: query.sql,
          query_params: query.parameters ?? {},
          format: 'JSONEachRow',
          abort_signal: lifetime.signal,
        });
        return response.json<T>();
      },
      {
        deployment: 'noemata',
        tables: new Map([
          [
            'spans#spans',
            resourceTableOf(table, parameterizedRelationOf('spans', { table, scalars: new Map() })),
          ],
        ]),
        declarations: new Map(),
      },
    );
    expect(
      Object.fromEntries(
        typed.map(({ name, resource }) => [
          name.slice(name.indexOf('#') + 1),
          'column' in resource ? resource.column.type : null,
        ]),
      ),
    ).toEqual({
      session: 'LowCardinality(String)',
      service: 'LowCardinality(String)',
      failed: 'UInt8',
      peer: 'Nullable(String)',
      hour: 'DateTime',
    });
  });
});
