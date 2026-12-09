import { concat, from, NEVER, Observable, of, throwError } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { evaluateBothWays } from '../../nodes/testing/evaluate_both_ways.ts';
import { standaloneStages } from '../../nodes/testing/standalone_stages.ts';
import { CountedExecutions } from './counted_executions.ts';
import { constantSource, type SourceInput } from './expression_source.ts';
import type { Stages } from './stages.ts';

/** A stream that emits `value` after a timer and does not complete. */
function later<T>(value: T): Observable<T> {
  return concat(from(new Promise<T>((resolve) => setTimeout(() => resolve(value), 0))), NEVER);
}

/** Creates a source with a fresh {@link Stages} for {@link evaluateBothWays}. */
function staged<T>(build: (stages: Stages) => SourceInput<T>) {
  return () => {
    const stages = standaloneStages();
    return { source: build(stages), dispose: () => stages.dispose() };
  };
}

describe('Stages', () => {
  test('map reads synchronous sources synchronously', () => {
    const stages = standaloneStages();
    const sum = stages.map([constantSource(1), of(2)], (a, b) => a + b);
    expect(sum.evaluate()).toBe(3);
  });

  test('map and switchMap give the first value of their stream', async () => {
    const outcomes = await Promise.all([
      evaluateBothWays(
        staged((stages) => stages.map([later(1), constantSource(2)], (a, b) => ({ a, b }))),
      ),
      evaluateBothWays(
        staged((stages) =>
          stages.switchMap([later(2)], (n) => stages.map([later(n * 10)], (m) => m + 1)),
        ),
      ),
    ]);
    expect(outcomes).toEqual([{ value: { a: 1, b: 2 } }, { value: 21 }]);
  });

  test('fails with the error of a source or of the project function', async () => {
    const outcomes = await Promise.all([
      evaluateBothWays(
        staged((stages) => stages.map([throwError(() => 'source')], (value) => value)),
      ),
      evaluateBothWays(
        staged((stages) =>
          stages.switchMap([later(1)], (): Observable<number> => {
            throw 'project';
          }),
        ),
      ),
      evaluateBothWays(
        staged((stages) =>
          stages.map(
            [later(1)],
            (): string => {
              throw 'recovered';
            },
            { catchError: (error) => `caught ${String(error)}` },
          ),
        ),
      ),
    ]);
    expect(outcomes).toEqual([
      { error: 'source' },
      { error: 'project' },
      { value: 'caught recovered' },
    ]);
  });

  test('keeps the evaluation until disposed, which ends the work it holds', async () => {
    const events: string[] = [];
    const stages = standaloneStages();
    const held = new Observable<number>((subscriber) => {
      events.push('subscribe');
      subscriber.next(1);
      return () => events.push('unsubscribe');
    });
    const stage = stages.switchMap([constantSource(0)], () => held);
    const first = stage.evaluate();
    const second = stage.evaluate();
    events.push(`evaluated ${String(first)} ${String(second)}`);
    stages.dispose();
    expect(events).toEqual(['subscribe', 'evaluated 1 1', 'unsubscribe']);
  });

  test('runs a stage once when it is read again after its source settled', async () => {
    const stages = standaloneStages();
    let runs = 0;
    let finish: (value: number) => void = () => {};
    const source = stages.switchMap([constantSource(1)], (value) => Promise.resolve(value));
    const stage = stages.switchMap([source], (value) => {
      runs++;
      return new Promise<number>((resolve) => {
        finish = () => resolve(value + 1);
      });
    });
    const first = stage.evaluate();
    // The source has settled and the stage is still running.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = stage.evaluate();
    finish(0);
    const values = await Promise.all([first, second]);
    const third = await stage.evaluate();
    expect({ runs, values, third }).toEqual({ runs: 1, values: [2, 2], third: 2 });
    stages.dispose();
  });

  test('counts a pending evaluation until a dependent execution starts', async () => {
    const executions = new CountedExecutions();
    const stages = standaloneStages(executions);
    const events: string[] = [];
    let endSecond: (() => void) | null = null;
    // The first execution ends before its value reaches the stage, which
    // starts the second execution several microtasks later.
    const first = new Observable<number>((subscriber) => {
      const end = executions.begin();
      setTimeout(() => {
        end();
        void Promise.resolve().then(() => subscriber.next(1));
      }, 0);
    });
    const stage = stages.switchMap([first], (value) => {
      events.push('second started');
      endSecond = executions.begin();
      return of(value + 1);
    });
    const evaluation = Promise.resolve(stage.evaluate());
    const idle = executions.idle().then(() => events.push('idle'));
    await evaluation;
    await new Promise((resolve) => setTimeout(resolve, 0));
    events.push('second ended');
    endSecond!();
    await idle;
    expect(events).toEqual(['second started', 'second ended', 'idle']);
  });
});
