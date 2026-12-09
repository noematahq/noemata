import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { InMemoryFragmentCode } from '@noemata/sql/plan/in_memory_fragment_code.ts';
import { floatValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemoryExpression, InMemoryScalar } from '@noemata/sql/plan/query_plan.ts';
import {
  compiledFragmentCode,
  compileInMemoryScalar,
  oncePerCompilation,
  type InMemoryArgumentsEvaluate,
  type InMemoryFragmentArguments,
} from './in_memory_expression.ts';

const FLOAT = floatValueType(64, true);

const argument = (ref: number): InMemoryExpression<number> => ({ column: { ref } });
const literal = (value: number): InMemoryExpression<number> => ({ literal: { value, id: null } });

/**
 * A body with one instruction of each kind that compiles operands in a list
 * or in branches, and a sum that occurs twice, which the code shares.
 */
function body(): InMemoryExpression<number> {
  const sum: InMemoryExpression<number> = {
    add: { left: argument(0), right: literal(1), type: FLOAT },
  };
  return {
    case: {
      operand: null,
      nulls_equal: false,
      branches: [
        {
          when: {
            compare: { operator: 'greater_than', left: sum, right: literal(10), strings: 'utf8' },
          },
          then: { coalesce: { expressions: [argument(1), sum] } },
        },
      ],
      otherwise: {
        cast: { nulls: 'propagate', expression: sum, source_type: FLOAT, type: FLOAT },
      },
    },
  };
}

/** Arguments that count the reads of each argument index. */
class CountedArguments implements InMemoryFragmentArguments {
  readonly reads: number[] = [0, 0];
  readonly #values: readonly InMemoryScalar[];

  constructor(values: readonly InMemoryScalar[]) {
    this.#values = values;
  }

  argument(index: number): InMemoryScalar {
    this.reads[index]! += 1;
    return this.#values[index]!;
  }

  oncePerExecution<T>(compute: (use: InMemoryFragmentArguments) => T): T {
    return compute(this);
  }
}

/** The compiled code of a fresh code over {@link body}, with a reference to the body that does not keep it. */
function compiledWithBodyReference(): {
  evaluate: InMemoryArgumentsEvaluate;
  body: WeakRef<object>;
} {
  const code = new InMemoryFragmentCode(body(), false, false);
  return { evaluate: compiledFragmentCode(code), body: new WeakRef(code.body) };
}

/** A body that returns argument 0 through a subexpression that occurs twice, which the code keeps. */
function keepingBody(): InMemoryExpression<number> {
  const kept: InMemoryExpression<number> = { coalesce: { expressions: [argument(0)] } };
  return { coalesce: { expressions: [kept, kept] } };
}

/**
 * Evaluates `evaluate` with a large list as argument 0 and returns a
 * reference to the list that does not keep it.
 */
function evaluateLargeList(evaluate: (list: InMemoryScalar) => InMemoryScalar): WeakRef<object> {
  const list = new Array<number>(100_000).fill(1);
  if (evaluate(list) !== list) {
    throw new Error('The body does not return its argument.');
  }
  return new WeakRef(list);
}

describe('compiledFragmentCode', () => {
  it('keeps no value of a repeated subexpression once an evaluation ends', async () => {
    const evaluate = compiledFragmentCode(new InMemoryFragmentCode(keepingBody(), false, false));
    const list = evaluateLargeList((value) => evaluate(new CountedArguments([value])));
    await collectGarbage();
    expect({
      collected: list.deref() === undefined,
      value: evaluate(new CountedArguments([4])),
    }).toEqual({ collected: true, value: 4 });
  });

  it('keeps no value or argument of a nested fragment once an evaluation ends', async () => {
    const inner = new InMemoryFragmentCode(keepingBody(), false, false);
    const outer = new InMemoryFragmentCode(
      { fragment: { code: inner, arguments: [argument(0)] } },
      false,
      false,
    );
    const evaluate = compiledFragmentCode(outer);
    const list = evaluateLargeList((value) => evaluate(new CountedArguments([value])));
    await collectGarbage();
    expect({
      collected: list.deref() === undefined,
      value: evaluate(new CountedArguments([4])),
    }).toEqual({ collected: true, value: 4 });
  });

  it('evaluates a fragment whose argument is a use of the same code', () => {
    const code = new InMemoryFragmentCode(keepingBody(), false, false);
    const nested: InMemoryExpression<number> = {
      add: {
        left: {
          fragment: {
            code,
            arguments: [{ add: { left: argument(0), right: literal(1), type: FLOAT } }],
          },
        },
        right: { fragment: { code, arguments: [argument(0)] } },
        type: FLOAT,
      },
    };
    const evaluate = compiledFragmentCode(
      new InMemoryFragmentCode(
        { fragment: { code, arguments: [{ fragment: { code, arguments: [nested] } }] } },
        false,
        false,
      ),
    );
    expect([evaluate(new CountedArguments([2])), evaluate(new CountedArguments([5]))]).toEqual([
      5, 11,
    ]);
  });

  it('computes kept values again in a use of the same code that starts after the enclosing use kept them', () => {
    // `code(y, z)` is `k + k + z` with `k = coalesce(y)`.
    const kept: InMemoryExpression<number> = { coalesce: { expressions: [argument(0)] } };
    const code = new InMemoryFragmentCode(
      {
        add: {
          left: { add: { left: kept, right: kept, type: FLOAT } },
          right: argument(1),
          type: FLOAT,
        },
      },
      false,
      false,
    );
    // `code(x, code(x + 1, 0))`, which is `2x + 2(x + 1)`.
    const evaluate = compiledFragmentCode(
      new InMemoryFragmentCode(
        {
          fragment: {
            code,
            arguments: [
              argument(0),
              {
                fragment: {
                  code,
                  arguments: [
                    { add: { left: argument(0), right: literal(1), type: FLOAT } },
                    literal(0),
                  ],
                },
              },
            ],
          },
        },
        false,
        false,
      ),
    );
    expect([evaluate(new CountedArguments([1])), evaluate(new CountedArguments([2]))]).toEqual([
      6, 10,
    ]);
  });

  it('evaluates a nested fragment whose argument evaluates the code that holds it', () => {
    // `inner(y)` is `k + k + y` with `k = coalesce(y)`, and `outer(x)` is `inner(x)`.
    const kept: InMemoryExpression<number> = { coalesce: { expressions: [argument(0)] } };
    const inner = new InMemoryFragmentCode(
      {
        add: {
          left: { add: { left: kept, right: kept, type: FLOAT } },
          right: argument(0),
          type: FLOAT,
        },
      },
      false,
      false,
    );
    const outer = new InMemoryFragmentCode(
      { fragment: { code: inner, arguments: [argument(0)] } },
      false,
      false,
    );
    const evaluate = compiledFragmentCode(
      new InMemoryFragmentCode(
        {
          fragment: {
            code: outer,
            arguments: [{ fragment: { code: outer, arguments: [argument(0)] } }],
          },
        },
        false,
        false,
      ),
    );
    expect([evaluate(new CountedArguments([1])), evaluate(new CountedArguments([2]))]).toEqual([
      9, 18,
    ]);
  });

  it('evaluates a repeated subexpression once per evaluation', () => {
    const code = new InMemoryFragmentCode(body(), false, false);
    const evaluate = compiledFragmentCode(code);
    const high = new CountedArguments([20, null]);
    const low = new CountedArguments([2, 7]);
    expect({
      values: [evaluate(high), evaluate(low), evaluate(low)],
      reads: [high.reads, low.reads],
      shared: compiledFragmentCode(code) === evaluate,
    }).toEqual({
      values: [21, 3, 3],
      reads: [
        [1, 1],
        [2, 0],
      ],
      shared: true,
    });
  });

  it('keeps no part of the body or of the compilation once compiled', async () => {
    const { evaluate, body } = compiledWithBodyReference();
    await collectGarbage();
    expect({
      collected: body.deref() === undefined,
      value: evaluate(new CountedArguments([2, 7])),
    }).toEqual({ collected: true, value: 3 });
  });
});

describe('compileInMemoryScalar', () => {
  it('keeps no instruction once compiled', async () => {
    const compile = () => {
      const expression = body();
      const evaluate = compileInMemoryScalar(
        expression,
        (ref) => () => [5, 9][ref]!,
        () => () => null,
        oncePerCompilation,
      );
      return { evaluate, expression: new WeakRef(expression) };
    };
    const { evaluate, expression } = compile();
    await collectGarbage();
    expect({ collected: expression.deref() === undefined, value: evaluate(0) }).toEqual({
      collected: true,
      value: 6,
    });
  });
});
