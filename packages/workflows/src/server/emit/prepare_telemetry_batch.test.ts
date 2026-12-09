import { describe, expect, it } from 'vitest';
import { dictionary, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { createEmitProjection } from '@noemata/frames/shared/effects/emit_batch.ts';
import { planEmit } from '@noemata/frames/shared/effects/emit_plan.ts';
import { decodeSQLTable } from '@noemata/frames/shared/db/sql_worker_codec.ts';
import { nestTable } from '@noemata/table/ops/nest.ts';
import { prepareTelemetryBatch } from './prepare_telemetry_batch.ts';
import { telemetryInstructions } from './telemetry_instructions.ts';

const identity = {
  runId: 'run',
  stepIndex: 1,
  workflowRef: 'test',
  workflowTitle: 'Test workflow',
  intervalMs: null,
  workflowHash: 'hash',
  workflowFrame: null,
};

describe.each(['inline', 'worker'] as const)('prepare telemetry in %s mode', (mode) => {
  it('excludes provenance from the snapshot and byte budget', () => {
    const source = { database: { query: { executed: 'large query '.repeat(10_000) } } };
    const plain = Table.fromArrays({ value: ['{"count":2}'] }).withColumnMeta({
      value: { codec: 'json', label: 'Value' },
    });
    const table = plain.withSource(source);
    const children = planEmit({ log: { body: { identifier: 'value' } } }).children;
    const prepared = prepareTelemetryBatch(
      { projection: createEmitProjection(children, table, identity, undefined) },
      mode,
    );
    const baseline = prepareTelemetryBatch(
      {
        projection: createEmitProjection(
          children,
          plain.withSource(undefined),
          identity,
          undefined,
        ),
      },
      mode,
    );
    if (!('projection' in prepared.batch)) {
      throw new Error('Expected a projection');
    }
    const projected = prepared.batch.projection.projected;
    const restored = projected instanceof Table ? projected : decodeSQLTable(projected);
    expect({
      source: restored.source,
      rows: restored.toRecords(),
      columnMeta: restored.columnMeta,
      inputSource: table.source,
      bytes: prepared.bytes,
    }).toEqual({
      source: undefined,
      rows: [{ value: { count: 2 } }],
      columnMeta: { value: { codec: 'json' } },
      inputSource: source,
      bytes: baseline.bytes,
    });
  });

  it('retains only codecs and snapshots occurrence values without mutating inputs', () => {
    const nested = { value: 'original' };
    const table = Table.fromArrays({ value: [1] })
      .withMeta({ nested })
      .withColumnMeta({ value: { nested } });
    const plan = planEmit({ log: { body: { literal: 'original' } } });
    const frame = { frameId: 'frame', routeId: 'route' };
    const projection = createEmitProjection(
      plan.children,
      table,
      { ...identity, workflowFrame: frame },
      { start: 0, end: 60_000 },
    );
    const prepared = prepareTelemetryBatch({ projection }, mode);
    nested.value = 'changed';
    projection.identity.runId = 'changed';
    projection.defaults.defaultTime = -1;
    frame.frameId = 'changed';
    expect(prepared.bytes).toBeGreaterThan(0);
    if (!('projection' in prepared.batch)) {
      throw new Error('Expected a projection');
    }
    const projected = prepared.batch.projection.projected;
    const restored = projected instanceof Table ? projected : decodeSQLTable(projected);
    expect({
      meta: restored.meta.nested,
      columnMeta: restored.columnMeta.value?.nested,
      identity: prepared.batch.projection.identity,
      defaults: prepared.batch.projection.defaults,
    }).toEqual({
      meta: undefined,
      columnMeta: undefined,
      identity: { ...identity, workflowFrame: { frameId: 'frame', routeId: 'route' } },
      defaults: { defaultTime: 60_000, defaultStart: 0, occurrence: '1970-01-01T00:01:00.000Z' },
    });
    expect(table.toRecords()).toEqual([{ value: 1 }]);
    expect(table.meta.nested).toEqual({ value: 'changed' });
    expect(telemetryInstructions.read(prepared.batch.projection.instructions)).toEqual(
      plan.children,
    );
  });

  it('keeps complete nested-table codec values and snapshots their mutable metadata', () => {
    const annotation = { value: 'original' };
    const input = Table.fromArrays({ group: ['a'], value: ['{"count":2}'] })
      .withMeta({ annotation })
      .withColumnMeta({ value: { codec: 'json', label: 'Value' } });
    const table = nestTable(input, ['group'], 'nested');
    const plan = planEmit({ log: { body: { identifier: 'nested' } } });
    const prepared = prepareTelemetryBatch(
      { projection: createEmitProjection(plan.children, table, identity, undefined) },
      mode,
    );
    annotation.value = 'changed';
    if (!('projection' in prepared.batch)) {
      throw new Error('Expected a projection');
    }
    const projected = prepared.batch.projection.projected;
    const restored = projected instanceof Table ? projected : decodeSQLTable(projected);
    const nested = restored.getChild('nested').raw(0);
    if (!(nested instanceof Table)) {
      throw new Error('Expected a nested table');
    }
    expect({
      rows: nested.toRecords(),
      annotation: nested.meta.annotation,
      columnMeta: nested.columnMeta,
    }).toEqual({
      rows: [{ value: { count: 2 } }],
      annotation: { value: 'original' },
      columnMeta: { value: { codec: 'json', label: 'Value' } },
    });
  });

  it('ignores presentation metadata while counting large shared instructions on every batch', () => {
    const plan = planEmit({ log: { body: { literal: '🌍'.repeat(10_000) } } });
    const plain = Table.fromArrays({ value: [1] });
    const presentation = { label: 'x'.repeat(100_000), callback: () => 'main thread' };
    const annotated = plain.withMeta(presentation).withColumnMeta({ value: presentation });
    const prepare = (table: Table) =>
      prepareTelemetryBatch(
        {
          projection: createEmitProjection(plan.children, table, identity, {
            start: 0,
            end: 60_000,
          }),
        },
        mode,
      );
    const first = prepare(annotated);
    const second = prepare(plain);
    if (!('projection' in first.batch) || !('projection' in second.batch)) {
      throw new Error('Expected projections');
    }
    expect(first.batch.projection.instructions).toBe(second.batch.projection.instructions);
    expect(first.bytes).toBe(second.bytes);
    expect(first.bytes).toBeGreaterThan(first.batch.projection.instructions.buffer.byteLength);
    expect(first.bytes).toBeGreaterThan(40_000);
    expect(annotated.meta).toMatchObject(presentation);
  });
});

it('counts a multi-batch projection by its own record batches in both modes', () => {
  const plan = planEmit({ log: { body: { literal: 'batched' } } });
  const table = Table.fromArrays(
    { service: ['cart', 'checkout', 'cart'] },
    { types: { service: dictionary(utf8()) }, maxBatchRows: 2 },
  );
  const projection = createEmitProjection(plan.children, table, identity, undefined);
  const inline = prepareTelemetryBatch({ projection }, 'inline');
  const worker = prepareTelemetryBatch({ projection }, 'worker');
  if (!('projection' in inline.batch) || !(inline.batch.projection.projected instanceof Table)) {
    throw new Error('Expected an inline table');
  }
  expect({
    batches: inline.batch.projection.projected
      .toArrow()
      .children.map((column) => column.data.length),
  }).toEqual({ batches: [2] });
  expect(worker.bytes).toBeGreaterThan(0);
  expect(worker.bytes).toBeLessThanOrEqual(inline.bytes);
});
