import { expect, it } from 'vitest';
import {
  floatValueType,
  integerValueType,
  type InMemoryValueType,
} from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { planInMemory } from '@noemata/sql/testing/plan_in_memory_query.ts';
import {
  inMemoryInputReads,
  specializeInMemoryPlan,
  type SpecializedInMemoryPlan,
} from '@noemata/sql/plan/specialize_in_memory_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const select = q.uncached.select({
  from: q.uncached.ident('t'),
  items: [
    q.uncached.selectItem(q.uncached.ident('a')),
    q.uncached.aliasedSelectItem(
      q.uncached.selectItem(
        q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number(1)),
      ),
      q.uncached.unqualifiedIdentifier('one'),
    ),
  ],
});

const INT32 = integerValueType(32, true);

/** The schema of a table with `columns` in order, each an `Int32` unless `types` names another type. */
function schemaOf(
  columns: readonly string[],
  types: Readonly<Record<string, InMemoryValueType>> = {},
): InMemorySchema {
  return {
    columns: new Set(columns),
    unorderable: new Set<string>(),
    scalar_types: new Map(columns.map((column) => [column, types[column] ?? INT32])),
  };
}

/** The specialization of `select` over a table `t` with `schema`. */
function specialize(schema: InMemorySchema): SpecializedInMemoryPlan {
  const { plan } = planInMemory(select, {}, clickhouseDialect);
  if (!('statement' in plan)) {
    throw new Error(`expected a statement plan, got remote: ${plan.remote.reason}`);
  }
  return specializeInMemoryPlan(
    plan.statement,
    new Map([['t', schema]]),
    clickhouseDialect.inMemoryTypeRules,
    [],
  );
}

/** The specialization of `select` over a table `t` with these columns, as its kind. */
function specialized(columns: readonly string[]): string {
  const result = specialize(schemaOf(columns));
  return 'in_memory' in result ? 'in_memory' : result.remote.keyword;
}

it('refuses inputs with a column named like a column the plan computes', () => {
  expect([specialized(['a']), specialized(['a', '__computed_1'])]).toEqual([
    'in_memory',
    'hidden_column_name',
  ]);
});

it('records what the specialization read of the input schema', () => {
  const result = specialize(schemaOf(['a', 'b']));
  if (!('in_memory' in result)) {
    throw new Error(result.remote.reason);
  }
  const reads = inMemoryInputReads(result.inputs, 't');
  const { source } = result.in_memory;
  const positions = (schema: InMemorySchema) => {
    reads.bind(schema);
    return 'external_columns' in source ? [...source.external_columns.positions] : null;
  };
  expect({
    whole: reads.whole,
    same: reads.matches(schemaOf(['a', 'b'])),
    'another unread column': reads.matches(schemaOf(['c', 'a'])),
    'a column named like a computed column': reads.matches(schemaOf(['a', '__computed_1'])),
    'no read column': reads.matches(schemaOf(['b'])),
    'a read column of another type': reads.matches(schemaOf(['a'], { a: floatValueType(64) })),
    'an unread column of another type': reads.matches(
      schemaOf(['a', 'b'], { b: floatValueType(64) }),
    ),
    positions: [positions(schemaOf(['a', 'b'])), positions(schemaOf(['c', 'a']))],
  }).toEqual({
    whole: null,
    same: true,
    'another unread column': true,
    'a column named like a computed column': false,
    'no read column': false,
    'a read column of another type': false,
    'an unread column of another type': true,
    positions: [[0], [1]],
  });
});
