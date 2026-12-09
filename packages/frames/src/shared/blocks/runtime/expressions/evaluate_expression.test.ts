import { concat, EMPTY, NEVER, Observable, of, throwError } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { isAbortError } from '@noemata/std/abort.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { Context } from '../context/context.ts';
import { Registry } from '../registry.ts';
import { EmptyExpression } from '../../nodes/testing/empty_expression.ts';
import { ExpressionError } from '../engine_errors.ts';
import { compilingNodeContext } from './compiling_node_context.ts';
import { evaluateExpression } from './evaluate_expression.ts';
import { CompletedWithoutValueError } from './expression_source_errors.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { Stages } from './stages.ts';
import { SwitchedOutput } from './switched_output.ts';

/** What the instances of one test did. */
interface Log {
  events: string[];
  /** Ends the execution that `@expr/tracked` started. */
  end: (() => void) | null;
}

/**
 * Registers test types:
 * - `@expr/value`: emits its input and does not complete.
 * - `@expr/throws`: throws an error with its input as the message from `next`.
 * - `@expr/fails`: fails with its input.
 * - `@expr/tracked`: emits its input, then starts an execution that fails the
 *   output with `late` when it ends.
 * - `@expr/empty_source`: follows a source that completes without a value.
 * - `@expr/empty_output`: an `output$` that completes without a value.
 * - `@expr/empty_stage`: a stage over a source that completes without a value.
 * - `@expr/empty_later`: follows, after a microtask, an `ExpressionSource`
 *   whose source completed without a value.
 */
function createRegistry(log: Log): Registry<ExpressionInstanceClass> {
  const registry = new Registry<ExpressionInstanceClass>();
  const types: Record<string, ExpressionInstanceClass> = {
    '@expr/value': class extends ExpressionInstance {
      readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

      next(input: unknown): void {
        this.output$.next(concat(of(input), NEVER));
      }

      dispose(): void {
        log.events.push('dispose');
        this.output$.complete();
      }
    },
    '@expr/throws': class extends ExpressionInstance {
      readonly output$ = NEVER;

      next(input: unknown): void {
        throw new Error(String(input));
      }

      dispose(): void {}
    },
    '@expr/fails': class extends ExpressionInstance {
      readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

      next(input: unknown): void {
        this.output$.next(throwError(() => input));
      }

      dispose(): void {
        this.output$.complete();
      }
    },
    '@expr/tracked': class extends ExpressionInstance {
      readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

      next(input: unknown): void {
        this.output$.next(
          new Observable<unknown>((subscriber) => {
            subscriber.next(input);
            const end = this.env.executions.begin({ blocking: false });
            log.end = () => {
              end();
              subscriber.error('late');
            };
          }),
        );
      }

      dispose(): void {
        this.output$.complete();
      }
    },
    '@expr/empty_source': EmptyExpression,
    '@expr/empty_output': class extends ExpressionInstance {
      readonly output$ = EMPTY;

      next(): void {}

      dispose(): void {}
    },
    '@expr/empty_stage': class extends ExpressionInstance {
      private readonly stages = new Stages(this.env);
      readonly output$ = this.stages.map([EMPTY], (value) => value);

      next(): void {}

      dispose(): void {
        this.stages.dispose();
      }
    },
    '@expr/empty_later': class extends ExpressionInstance {
      readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
      private readonly inner = new SwitchedOutput<unknown>(this.env.owner);

      next(): void {
        this.inner.next(EMPTY);
        queueMicrotask(() => this.output$.next(this.inner));
      }

      dispose(): void {
        this.inner.complete();
        this.output$.complete();
      }
    },
  };
  for (const [type, instanceClass] of Object.entries(types)) {
    registry.registerValue(type, instanceClass);
  }
  return registry;
}

async function setup(): Promise<{ log: Log; evaluate: Evaluate }> {
  const log: Log = { events: [], end: null };
  const registry = createRegistry(log);
  await Promise.all(registry.types().map((type) => registry.get(type)));
  const evaluate: Evaluate = (expression, options) =>
    evaluateExpression({
      context: new Context(),
      registry,
      telemetry: compilingNodeContext('test'),
      expression,
      signal: options?.signal ?? null,
      waitForIdle: options?.waitForIdle ?? false,
    });
  return { log, evaluate };
}

type Evaluate = (
  expression: AbstractExpression,
  options?: { signal?: AbortSignal; waitForIdle?: boolean },
) => ReturnType<typeof evaluateExpression>;

describe('evaluateExpression', () => {
  test('resolves with the first value and disposes the slot', async () => {
    const { log, evaluate } = await setup();
    const evaluation = await evaluate({ '@expr/value': 1 });
    expect({ evaluation, events: log.events }).toEqual({
      evaluation: { value: 1 },
      events: ['dispose'],
    });
  });

  test('resolves with the error that next throws or the output fails with', async () => {
    const { evaluate } = await setup();
    const thrown = await evaluate({ '@expr/throws': 'thrown' });
    const failed = await evaluate({ '@expr/fails': 'failed' });
    expect({
      thrown: 'error' in thrown && ((thrown.error as Error).cause as Error).message,
      failed: 'error' in failed && (failed.error as Error).cause,
    }).toEqual({ thrown: 'thrown', failed: 'failed' });
  });

  test.each(['@expr/empty_source', '@expr/empty_output', '@expr/empty_stage', '@expr/empty_later'])(
    'resolves with an error when %s completes without a value',
    async (type) => {
      const { evaluate } = await setup();
      const evaluation = await evaluate({ [type]: null }, { waitForIdle: true });
      const error = 'error' in evaluation ? evaluation.error : null;
      expect({
        attributed: ExpressionError.is(error),
        cause: CompletedWithoutValueError.is((error as Error | null)?.cause),
      }).toEqual({ attributed: true, cause: true });
    },
  );

  test('waits for idle executions, and keeps the first value when the output fails later', async () => {
    const { log, evaluate } = await setup();
    let settled = false;
    const evaluation = evaluate({ '@expr/tracked': 1 }, { waitForIdle: true }).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = settled;
    log.end?.();
    const result = await evaluation;
    expect({ before, result }).toEqual({ before: false, result: { value: 1 } });
  });

  test('does not wait for executions without waitForIdle', async () => {
    const { evaluate } = await setup();
    expect(await evaluate({ '@expr/tracked': 1 })).toEqual({ value: 1 });
  });

  test('rejects with an AbortError when the signal aborts first, and disposes the slot', async () => {
    const { log, evaluate } = await setup();
    const controller = new AbortController();
    const evaluation = evaluate(
      { '@expr/value': 1 },
      {
        signal: controller.signal,
        waitForIdle: true,
      },
    ).catch((error: unknown) => error);
    // `@expr/value` emits, but the wait for idle executions has not ended yet.
    controller.abort();
    const error = await evaluation;
    expect({ abort: isAbortError(error), events: log.events }).toEqual({
      abort: true,
      events: ['dispose'],
    });
  });
});
