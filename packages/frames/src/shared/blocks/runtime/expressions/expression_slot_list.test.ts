import { of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Context } from '../context/context.ts';
import { Registry } from '../registry.ts';
import { compilingNodeContext } from './compiling_node_context.ts';
import { untrackedExecutions } from './execution_tracker.ts';
import { createExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { ExpressionSlotList } from './expression_slot_list.ts';
import { SwitchedOutput } from './switched_output.ts';
import { UpdateBatch } from './update_batch.ts';

const created: Tracked[] = [];

class Tracked extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  input: unknown = undefined;
  disposed = false;

  constructor(...args: ConstructorParameters<typeof ExpressionInstance>) {
    super(...args);
    created.push(this);
  }

  next(input: unknown): void {
    this.input = input;
    this.output$.next(of(input));
  }

  dispose(): void {
    this.disposed = true;
    this.output$.complete();
  }
}

function createList() {
  created.length = 0;
  const registry = new Registry<ExpressionInstanceClass>();
  registry.registerValue('@expr/tracked', Tracked);
  return new ExpressionSlotList(
    createExpressionEnvironment({
      batch: new UpdateBatch(),
      context: new Context(),
      registry,
      executions: untrackedExecutions,
      telemetry: compilingNodeContext('test'),
    }),
  );
}

function summary() {
  return created.map((instance) => ({ input: instance.input, disposed: instance.disposed }));
}

describe('ExpressionSlotList', () => {
  test('keeps the outputs array while the number of positions is unchanged', () => {
    const list = createList();
    const a = { '@expr/tracked': 'a' };
    const b = { '@expr/tracked': 'b' };
    const grew = list.set([a, b]);
    const outputs = list.outputs$;
    const unchanged = list.set([a, { '@expr/tracked': 'c' }]);

    expect({ grew, unchanged, stable: outputs === list.outputs$ }).toEqual({
      grew: true,
      unchanged: false,
      stable: true,
    });
    expect(summary()).toEqual([
      { input: 'a', disposed: false },
      { input: 'b', disposed: true },
      { input: 'c', disposed: false },
    ]);
  });

  test('disposes positions past the end of the list', () => {
    const list = createList();
    list.set([{ '@expr/tracked': 'a' }, { '@expr/tracked': 'b' }]);
    const shrank = list.set([{ '@expr/tracked': 'a2' }]);

    expect({ shrank, length: list.outputs$.length }).toEqual({ shrank: true, length: 1 });
    expect(summary()).toEqual([
      { input: 'a', disposed: true },
      { input: 'b', disposed: true },
      { input: 'a2', disposed: false },
    ]);
  });

  test('dispose disposes every position', () => {
    const list = createList();
    list.set([{ '@expr/tracked': 'a' }, 1]);
    list.dispose();
    expect({ summary: summary(), outputs: list.outputs$ }).toEqual({
      summary: [{ input: 'a', disposed: true }],
      outputs: [],
    });
  });
});
