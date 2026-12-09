import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryFragmentProgram } from '@noemata/sql/plan/in_memory_fragment_program.ts';
import { InMemoryTableColumns } from '@noemata/sql/plan/in_memory_table_columns.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { PlanCodeBuilder } from '@noemata/sql/plan/plan_code.ts';
import { perExecutionFragmentUse } from '@noemata/sql/plan/plan_fragments.ts';
import { typeInMemoryPlan } from '@noemata/sql/plan/type_in_memory_plan.ts';
import { COLUMN_READS } from '@noemata/sql/plan/untyped_plan.ts';
import { rowSelectPlan } from '@noemata/sql/testing/row_select_plan.ts';
import { clickhouseDialect } from './dialect.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from './in_memory_rules.ts';
import { clickHouseJSONOperation } from './in_memory_json.ts';

const schema: InMemorySchema = {
  columns: new Set(['s', 'n', 'i']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['s', { value: { string: {} }, nullable: false }],
    ['n', { value: { string: {} }, nullable: true }],
    ['i', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
  ]),
};

function plan(sql: string) {
  return inlinedInMemoryFragments(
    planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      new Map([['ext', schema]]),
      {},
      clickhouseDialect,
    ).plan,
  );
}

/** The computed columns of `sql`, which must plan in memory. */
function computed(sql: string) {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  return planned.in_memory.operations.flatMap((operation) =>
    'compute' in operation ? operation.compute.columns : [],
  );
}

const STRING = { string: {} };
const UINT8 = { integer: { bits: 8, signed: false } };
const UINT64 = { integer: { bits: 64, signed: false } };
const INT64 = { integer: { bits: 64, signed: true } };
const TYPES = [STRING, STRING, UINT8, UINT64, INT64, UINT8];

describe('JSON functions in memory', () => {
  it('types each function as ClickHouse does and follows the operand nullability', () => {
    const sql = (source: string) =>
      `SELECT JSONExtractString(${source}, 'a') AS a, JSONExtractRaw(${source}, 'a') AS b, JSONHas(${source}, 'a') AS c, JSONLength(${source}, 'a') AS d, JSONExtractInt(${source}, 'a') AS e, JSONExtractBool(${source}, 'a') AS f FROM ext`;
    expect({
      plain: computed(sql('s')).map(({ type }) => type),
      nullable: computed(sql('n')).map(({ type }) => type),
    }).toEqual({
      plain: TYPES.map((value) => ({ value, nullable: false })),
      nullable: TYPES.map((value) => ({ value, nullable: true })),
    });
  });

  it('types the array functions as a list of non-nullable strings', () => {
    const types = computed(
      "SELECT JSONExtractArrayRaw(s, 'a') AS a, JSONExtract(s, 'a', 'Array(String)') AS b FROM ext",
    ).map(({ type }) => type);
    const strings = {
      value: { list: { element: { value: STRING, nullable: false } } },
      nullable: false,
    };
    expect(types).toEqual([strings, strings]);
  });

  it('reads a path through one document instruction and adds the ClickHouse default', () => {
    const [column] = computed("SELECT JSONExtractString(s, 'a', 'b') AS a FROM ext");
    expect(column!.expression).toEqual({
      coalesce: {
        expressions: [
          {
            json_text: {
              document: { json_document: { source: { column: { ref: 0 } } } },
              path: [
                { literal: { value: 'a', id: expect.any(Number) } },
                { literal: { value: 'b', id: expect.any(Number) } },
              ],
              unquote: true,
              numbers: { exponent_plus: false, nan: 'nan', infinity: 'inf', negative_zero: '-0' },
            },
          },
          { literal: { value: '', id: null } },
        ],
      },
    });
  });

  it.each([
    ['an integer key, which ClickHouse reads as a position', "JSONExtractString(s, 'a', 1)"],
    ['a key read from a column', 'JSONExtractString(s, n)'],
    ['a NULL key', 'JSONExtractString(s, NULL)'],
    ['a NULL key after a string key', "JSONHas(s, 'a', NULL)"],
    ['a source that is not a string', "JSONExtractString(i, 'a')"],
    ['a function without an instruction', "JSONExtractFloat(s, 'a')"],
    [
      'an array function over a nullable source, which ClickHouse rejects',
      'JSONExtractArrayRaw(n)',
    ],
    ['JSONExtract with a type other than Array(String)', "JSONExtract(s, 'a', 'Array(Int64)')"],
    ['JSONExtract without a type', 'JSONExtract(s)'],
  ])('%s stays remote', (_, expression) => {
    expect(isInMemoryPlan(plan(`SELECT ${expression} AS a FROM ext`))).toBe(false);
  });
});

describe("a JSON fragment's typed-code cache", () => {
  const schemas = new Map([
    [
      'ext',
      new InMemoryTableColumns({
        columns: new Set(['s', 'k']),
        unorderable: new Set(),
        scalar_types: new Map([
          ['s', scalarValueType('string')],
          ['k', scalarValueType('string')],
        ]),
      }),
    ],
  ]);
  const fragments: InMemoryFragmentProgram[] = [];

  /**
   * The typing of `SELECT JSONExtractString(s, <key>) AS v FROM ext` over
   * `fragments`, where the key is the parameter `{key:String}` with the
   * value `key`, or the column `k` for `null`.
   */
  function typing(key: string | null) {
    const code = new PlanCodeBuilder();
    const item = perExecutionFragmentUse(
      {
        apply: {
          op: clickHouseJSONOperation('JSONExtractString')!,
          arguments: [
            code.name('s', COLUMN_READS),
            key === null
              ? code.name('k', COLUMN_READS)
              : code.parameter(0, scalarValueType('string')),
          ],
        },
      },
      { code, fragments },
    )!;
    return typeInMemoryPlan(
      rowSelectPlan({
        table: 'ext',
        code: code.finish(),
        fragments,
        where: null,
        items: [
          { computed: { output: 'v', expression: item, windows: [], kind: 'case', call: null } },
        ],
      }),
      schemas,
      CLICKHOUSE_IN_MEMORY_RULES,
      key === null ? [] : [key],
    );
  }

  function typedFor(key: string) {
    const typed = typing(key);
    if (!('plan' in typed)) {
      throw new Error(`The plan does not type: ${typed.remote.keyword}`);
    }
    return typed;
  }

  it('holds one entry for every value of a key that is a value hole', () => {
    const keys = Array.from({ length: 17 }, (_, index) => `k${index}`);
    const typings = [...keys, ...keys].map(typedFor);
    const codes = new Set(
      typings.flatMap(({ plan }) =>
        plan.operations.flatMap((operation) =>
          'compute' in operation
            ? operation.compute.columns.flatMap(({ expression }) =>
                'fragment' in expression ? [expression.fragment.code] : [],
              )
            : [],
        ),
      ),
    );
    expect({
      programs: fragments.length,
      codes: codes.size,
      readsOtherKeys: typings.every(({ reads }) => reads.matches(['another key'])),
    }).toEqual({ programs: 1, codes: 1, readsOtherKeys: true });
  });

  it('does not use the code typed for a constant key for a key that is a column', () => {
    typedFor('a');
    const column = typing(null);
    expect({
      programs: fragments.length,
      column: 'remote' in column ? 'remote' : 'plan',
    }).toEqual({ programs: 1, column: 'remote' });
  });
});
