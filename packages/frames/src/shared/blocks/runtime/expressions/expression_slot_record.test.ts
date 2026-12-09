import { of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Context } from '../context/context.ts';
import { Registry } from '../registry.ts';
import { compilingNodeContext } from './compiling_node_context.ts';
import { untrackedExecutions } from './execution_tracker.ts';
import { createExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { ExpressionSlotRecord } from './expression_slot_record.ts';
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

function createRecord() {
  created.length = 0;
  const registry = new Registry<ExpressionInstanceClass>();
  registry.registerValue('@expr/tracked', Tracked);
  return new ExpressionSlotRecord(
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

describe('ExpressionSlotRecord', () => {
  test('keeps the outputs record while the set of keys is unchanged', () => {
    const record = createRecord();
    const a = { '@expr/tracked': 'a' };
    const added = record.set({ a, b: { '@expr/tracked': 'b' } });
    const outputs = record.outputs$;
    const unchanged = record.set({ a, b: { '@expr/tracked': 'c' } });

    expect({ added, unchanged, stable: outputs === record.outputs$ }).toEqual({
      added: true,
      unchanged: false,
      stable: true,
    });
    expect(summary()).toEqual([
      { input: 'a', disposed: false },
      { input: 'b', disposed: true },
      { input: 'c', disposed: false },
    ]);
  });

  test('disposes the slots of removed keys and reports a renamed key', () => {
    const record = createRecord();
    const a = { '@expr/tracked': 'a' };
    record.set({ a, b: { '@expr/tracked': 'b' } });
    const renamed = record.set({ a, c: { '@expr/tracked': 'c' } });
    const removed = record.set({ a });

    expect({ renamed, removed, keys: Object.keys(record.outputs$) }).toEqual({
      renamed: true,
      removed: true,
      keys: ['a'],
    });
    expect(summary()).toEqual([
      { input: 'a', disposed: false },
      { input: 'b', disposed: true },
      { input: 'c', disposed: true },
    ]);
  });

  test('dispose disposes every slot', () => {
    const record = createRecord();
    record.set({ a: { '@expr/tracked': 'a' }, b: 1 });
    record.dispose();
    expect({ summary: summary(), keys: Object.keys(record.outputs$) }).toEqual({
      summary: [{ input: 'a', disposed: true }],
      keys: [],
    });
  });
});
