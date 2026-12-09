import { afterEach, expect, it, vi } from 'vitest';
import { rowSelectPlan } from '../testing/row_select_plan.ts';
import { literalValueType, scalarValueType } from './in_memory_type.ts';
import type { InMemoryExpression, InMemoryQueryPlan } from './query_plan.ts';
import { decodeInMemoryPlanValue } from './in_memory_plan_storage.ts';
import { InMemoryPlanStorageError } from './in_memory_plan_storage_error.ts';
import { InMemoryStatement } from './in_memory_statement.ts';
import {
  boundPlanBufferBytes,
  publishBoundInMemoryPlan,
  SharedInMemoryPlan,
} from './shared_in_memory_plan.ts';
import { describeStatementPlanWork } from './in_memory_plan_work.ts';
import { PlanCodeBuilder } from './plan_code.ts';
import { COLUMN_READS, type UntypedStatementPlan } from './untyped_plan.ts';

afterEach(() => vi.unstubAllGlobals());

function expressionPlan(expression: InMemoryExpression<number>): InMemoryQueryPlan<number> {
  return {
    source: { external_table: { name: 't', alias: null } },
    operations: [
      { compute: { columns: [{ output: 'v', expression, type: scalarValueType('number') }] } },
    ],
  };
}

function fixture(): InMemoryQueryPlan<number> {
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  return {
    source: { external_table: { name: 't', alias: null } },
    operations: [
      {
        compute: {
          columns: [
            { output: 'left', expression: column, type: scalarValueType('number') },
            { output: 'right', expression: column, type: scalarValueType('number') },
            ...[
              NaN,
              Infinity,
              -Infinity,
              -0,
              0,
              0n,
              -(2n ** 63n),
              2n ** 64n - 1n,
              true,
              false,
              null,
              '😀\ud800\0',
              'x'.repeat(9000),
            ].map((value, index) => ({
              output: `literal_${index}`,
              expression: { literal: { value, id: null } },
              type: typeof value === 'number' ? scalarValueType('number') : literalValueType(value),
            })),
          ],
        },
      },
    ],
  };
}

/** The bound plan `buffer` holds. */
function decodedBound(buffer: ArrayBufferLike): InMemoryQueryPlan<number> {
  return decodeInMemoryPlanValue(buffer) as InMemoryQueryPlan<number>;
}

/** The statement plan of `SELECT * FROM ext [WHERE a]`, built as the planner builds it. */
function statementPlan(options: { filtered: boolean }): UntypedStatementPlan {
  const code = new PlanCodeBuilder();
  const where = options.filtered ? code.name('a', COLUMN_READS) : null;
  return rowSelectPlan({ table: 'ext', code: code.finish(), fragments: [], where, items: null });
}

it('publishes binary storage before any object read and preserves exact values and expression aliases', () => {
  const original = fixture();
  const read = vi.spyOn(SharedInMemoryPlan.prototype, 'read');
  try {
    const shared = publishBoundInMemoryPlan(original);
    expect({
      shared: shared.handle.buffer instanceof SharedArrayBuffer,
      reads: read.mock.calls.length,
      inputs: shared.inputs,
    }).toEqual({ shared: true, reads: 0, inputs: ['t'] });
    const received = decodedBound(structuredClone(shared.handle).buffer);
    expect(received).toEqual(original);
    const operation = received.operations[0]!;
    if (!('compute' in operation)) {
      throw new Error('Expected compute.');
    }
    expect(operation.compute.columns[0]!.expression).toBe(operation.compute.columns[1]!.expression);
    expect(shared.read()).toEqual(original);
    expect(publishBoundInMemoryPlan(fixture())).toBe(shared);
  } finally {
    read.mockRestore();
  }
});

it('reads the routing facts of a statement plan without input schemas', () => {
  const star = statementPlan({ filtered: false });
  const filtered = statementPlan({ filtered: true });
  expect({
    inputs: new InMemoryStatement(star).inputs,
    work: [describeStatementPlanWork(star), describeStatementPlanWork(filtered)],
  }).toEqual({
    inputs: ['ext'],
    work: [
      [{ name: 'ext', touches_rows: false, slices: [], columns: null }],
      [{ name: 'ext', touches_rows: true, slices: [], columns: null }],
    ],
  });
});

it.each(['unavailable', 'not isolated'])(
  'uses cloneable storage when shared memory is %s',
  (reason) => {
    vi.stubGlobal(
      reason === 'unavailable' ? 'SharedArrayBuffer' : 'crossOriginIsolated',
      reason === 'unavailable' ? undefined : false,
    );
    const original = fixture();
    const shared = publishBoundInMemoryPlan(original);
    const received = structuredClone(shared.handle);
    expect({
      ordinary: shared.handle.buffer instanceof ArrayBuffer,
      detached: shared.handle.buffer.byteLength === 0,
      plan: decodedBound(received.buffer),
    }).toEqual({ ordinary: true, detached: false, plan: original });
  },
);

it('rejects unknown storage versions and truncated records', () => {
  const handle = publishBoundInMemoryPlan(fixture()).handle;
  const truncated = new ArrayBuffer(8);
  new Uint8Array(truncated).set(new Uint8Array(handle.buffer, 0, 8));
  expect(() => decodeInMemoryPlanValue(new ArrayBuffer(8))).toThrow(InMemoryPlanStorageError);
  expect(() => decodeInMemoryPlanValue(truncated)).toThrow(InMemoryPlanStorageError);
});

it('keys independently constructed instructions alike across shared and ordinary storage', () => {
  const first = publishBoundInMemoryPlan(fixture()).handle;
  const second = publishBoundInMemoryPlan(structuredClone(fixture())).handle;
  vi.stubGlobal('crossOriginIsolated', false);
  const fallback = publishBoundInMemoryPlan(fixture()).handle;
  expect({
    equalIDs: first.plan_id === second.plan_id && first.plan_id === fallback.plan_id,
    sameBuffer: first.buffer === second.buffer,
    ordinaryFallback: fallback.buffer instanceof ArrayBuffer,
  }).toEqual({ equalIDs: true, sameBuffer: true, ordinaryFallback: true });
});

it('includes exact literal values and parameter positions in the instruction key', () => {
  const values = [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    0n,
    1n,
    2n ** 64n - 1n,
    '0',
    '\ud800',
    '\ufffd',
    null,
    false,
  ];
  const expressions: InMemoryExpression<number>[] = [
    ...values.map((value) => ({ literal: { value, id: null } })),
    { parameter: { index: 0 } },
    { parameter: { index: 1 } },
  ];
  const keys = expressions.map(
    (expression) => publishBoundInMemoryPlan(expressionPlan(expression)).handle.plan_id,
  );
  expect(new Set(keys).size).toBe(expressions.length);
});

it('includes source bindings, column positions, output names, types, and operations in the key', () => {
  const original = expressionPlan({ column: { ref: 0 } });
  const changedColumn = expressionPlan({ column: { ref: 1 } });
  const changedSource = { ...original, source: { external_table: { name: 'other', alias: null } } };
  const changedOutput = expressionPlan({ column: { ref: 0 } });
  const changedType = expressionPlan({ column: { ref: 0 } });
  for (const [plan, field, value] of [
    [changedOutput, 'output', 'other'],
    [changedType, 'type', scalarValueType('string')],
  ] as const) {
    const operation = plan.operations[0]!;
    if ('compute' in operation) {
      Object.assign(operation.compute.columns[0]!, { [field]: value });
    }
  }
  const plans = [
    original,
    changedColumn,
    changedSource,
    changedOutput,
    changedType,
    { ...original, operations: [] },
  ];
  expect(new Set(plans.map((plan) => publishBoundInMemoryPlan(plan).handle.plan_id)).size).toBe(
    plans.length,
  );
});

it('preserves expression alias topology in the instruction key', () => {
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const type = scalarValueType('number');
  const shared = expressionPlan({ add: { left: column, right: column, type } });
  const separate = expressionPlan({ add: { left: column, right: structuredClone(column), type } });
  expect(publishBoundInMemoryPlan(shared).handle.plan_id).not.toBe(
    publishBoundInMemoryPlan(separate).handle.plan_id,
  );
});

it('counts the bytes of the encoded plans that the table of interned plans holds', () => {
  const before = boundPlanBufferBytes();
  // A literal no other test plans, so that the plan is new to the table.
  const plan = expressionPlan({ literal: { value: 'counted-plan-7f3a', id: null } });
  const first = publishBoundInMemoryPlan(plan);
  const added = boundPlanBufferBytes() - before;
  publishBoundInMemoryPlan(expressionPlan({ literal: { value: 'counted-plan-7f3a', id: null } }));
  expect({ added, again: boundPlanBufferBytes() - before }).toEqual({
    added: first.handle.buffer.byteLength,
    again: first.handle.buffer.byteLength,
  });
});
