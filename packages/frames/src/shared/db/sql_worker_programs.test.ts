import { expect, it } from 'vitest';
import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemoryQueryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { SQLWorkerPrograms } from './sql_worker_programs.ts';
import { executeSQLWorker } from './execute_sql_worker.ts';
import {
  appendSQLInput,
  appendSQLResultBlock,
  encodeSQLBoundTask,
  SQLWireReader,
} from './sql_worker_codec.ts';

function fixture(output = 'sum') {
  const plan: InMemoryQueryPlan<number> = {
    source: { external_table: { name: 't', alias: null } },
    operations: [
      {
        compute: {
          columns: [
            {
              output,
              type: scalarValueType('number'),
              expression: {
                add: {
                  left: { column: { ref: 0 } },
                  right: { parameter: { index: 0 } },
                  type: scalarValueType('number'),
                },
              },
            },
          ],
        },
      },
    ],
  };
  return publishBoundInMemoryPlan(plan).handle;
}

it('reuses decoded programs across independently constructed plans, with fresh inputs and parameters', () => {
  const programs = new SQLWorkerPrograms();
  const first = programs.bound(structuredClone(fixture()));
  const run = (values: number[], parameters: number[]) =>
    first.run(new Map([['t', Table.fromArrays({ value: values })]]), parameters).toRecords();
  expect(() => run([3], [])).toThrow('parameter');
  const initial = run([1, 2], [10]);
  const again = programs.bound(structuredClone(fixture()));
  expect(() => run([3], [])).toThrow('parameter');
  expect({
    sameProgram: first === again,
    initial,
    later: run([7], [20]),
  }).toEqual({
    sameProgram: true,
    initial: [
      { value: 1, sum: 11 },
      { value: 2, sum: 12 },
    ],
    later: [{ value: 7, sum: 27 }],
  });
});

it('evicts by recency and reconstructs from a handle after eviction or worker replacement', () => {
  const programs = new SQLWorkerPrograms({ maxPlans: 2, maxBytes: 1024 * 1024 });
  const handles = [fixture('first'), fixture('second'), fixture('third')];
  const first = programs.bound(handles[0]!);
  const second = programs.bound(handles[1]!);
  programs.bound(handles[0]!);
  programs.bound(handles[2]!);
  const tables = new Map([['t', Table.fromArrays({ value: [1] })]]);
  const restarted = new SQLWorkerPrograms().bound(structuredClone(handles[0]!));
  expect({
    keptRecent: programs.bound(handles[0]!) === first,
    evicted: programs.bound(handles[1]!) !== second,
    restarted: restarted.run(tables, [1]).toRecords(),
  }).toEqual({
    keptRecent: true,
    evicted: true,
    restarted: first.run(tables, [1]).toRecords(),
  });
});

it('bounds encoded bytes and does not retain an oversized plan', () => {
  const first = fixture('one');
  const second = fixture('two');
  const programs = new SQLWorkerPrograms({ maxPlans: 10, maxBytes: first.buffer.byteLength });
  const entry = programs.bound(first);
  programs.bound(second);
  const small = new SQLWorkerPrograms({ maxPlans: 10, maxBytes: first.buffer.byteLength - 1 });
  expect({
    byteEviction: programs.bound(first) !== entry,
    oversized: small.bound(first) !== small.bound(first),
  }).toEqual({ byteEviction: true, oversized: true });
});

/** Runs the task that `message` starts over `input` and returns the result rows. */
function runTask(
  programs: SQLWorkerPrograms,
  message: unknown[],
  input: Table,
): Record<string, unknown>[] {
  appendSQLResultBlock(message, null);
  message.push('t');
  appendSQLInput(message, input);
  const result = executeSQLWorker(structuredClone(message), programs, null);
  const sent = structuredClone(result.value, { transfer: result.transferList });
  const reader = new SQLWireReader(sent);
  reader.arenaPacket();
  return reader.resultPacketTable(() => input).toRecords();
}

it('executes consecutive worker messages with changed parameters and tables', () => {
  const programs = new SQLWorkerPrograms();
  const handle = fixture();
  const run = (value: number, parameter: number) =>
    runTask(
      programs,
      encodeSQLBoundTask(handle, [parameter]),
      Table.fromArrays({ value: [value] }),
    );
  expect([run(1, 10), run(7, 20)]).toEqual([[{ value: 1, sum: 11 }], [{ value: 7, sum: 27 }]]);
});
