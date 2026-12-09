import { assert, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { q } from '@noemata/sql/query_node.ts';
import { parameterizedRelationOf } from '../../testing/clickhouse_view_fixtures.ts';
import { declaredTableKeys } from './table_definition_keys.ts';

it('checks source exposure for names retained during aggregate comparison', () => {
  const declared = declaredTableKeys(
    parameterizedRelationOf('data', {
      table: 'samples',
      timestamp: q.cached.syntax.expression('Time'),
      timeseries: { identity: [q.cached.syntax.expression('Host')] },
      relation: { query: { from: 'samples', select: ['Time', 'Host', 'Value'] } },
      scalars: new Map([
        [
          'Count',
          {
            title: 'Count',
            measure: testMeasure({
              counter: { value: 'Value', temporality: 'delta', nullable: false },
            }),
          },
        ],
      ]),
    }),
  );
  assert(!('refused' in declared));
  expect(
    declared.keys.expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, 'sumState(Count)')),
  ).toEqual({
    refused: 'the source projects Count 0 times; exactly one unchanged column is required',
  });
});
