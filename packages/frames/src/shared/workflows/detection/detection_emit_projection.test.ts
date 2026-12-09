import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { NodeQueryStep } from '../../blocks/nodes/expressions/query/node_query.ts';
import { InstanceStatement } from '../../db/instance_statement.ts';
import { lowerNodeQuery, nodeQuerySQL } from '../../testing/node_query_sql.ts';
import type { SourcedEmit } from '../../effects/prepared_emit.ts';
import { detectionEmits, detectionEmitsOver } from './detection_emit_projection.ts';
import { DetectionEmitProps } from './detection_emit_props.ts';
import { detectionEmitSource } from './detection_emit_source.ts';
import { parseObservedRoute } from './observed_route.ts';
import { prepareDetectionEmit } from './prepare_detection_emit.ts';
import { DetectionGroupIdentity } from './detection_record.ts';

const identity = new DetectionGroupIdentity(testInterning.cached, ['ServiceName']);
const observedRoute = parseObservedRoute('@otel/services/{ServiceName}');
const rows = [{ ServiceName: 'checkout', value: 3, has_data: 1 }];
const COLUMNS = ['ServiceName', 'value', 'has_data'];

/** The emit props of threshold gauges named `names`. */
function gauges(...names: string[]): DetectionEmitProps {
  return new DetectionEmitProps(identity, (columns) =>
    names.map((name) =>
      prepareDetectionEmit(testInterning.cached, {
        kind: 'threshold',
        detection: {},
        alerting: true,
        emit: { metric_gauge: { name, value: { identifier: 'value' } } },
        detectorMetrics: false,
        columns,
        identity,
        observedRoute,
      }),
    ),
  );
}

/** The node query of `emit` over the emit source. */
function queryOf(emit: SourcedEmit): NodeQueryStep {
  return emit;
}

/** The invocation the statement of `emit` binds for a one-minute window ending at `end`. */
function statementOf(emit: SourcedEmit, end: number): QueryInvocationNode {
  const { node } = lowerNodeQuery(
    queryOf(emit),
    { timezone: 'UTC', roundTimerange: false, timerange: { start: end - 60_000, end } },
    testDialect,
  );
  if (!QueryInvocationNode.is(node)) {
    throw new TypeError('expected a template invocation');
  }
  return node;
}

describe('detectionEmits', () => {
  test('binds the statements once and reads them in every run over the same columns', () => {
    const emits = detectionEmits(
      testInterning.cached,
      detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
      gauges('errors'),
      false,
    );
    const minute = Date.parse('2026-11-05T12:00:00Z');
    const first = detectionEmitsOver(emits, Table.fromDocuments(rows));
    const second = detectionEmitsOver(emits, Table.fromDocuments([{ ...rows[0], value: 7 }]));
    const [emit] = first.prepared;
    const early = statementOf(emit!, minute);
    const late = statementOf(emit!, minute + 60_000);
    expect({
      sameEmits: second === first,
      sameBody: late.prepared === early.prepared,
      sameArguments: late.arguments.every(
        (value, index) => index === 0 || value === early.arguments[index],
      ),
    }).toEqual({ sameEmits: true, sameBody: true, sameArguments: true });
  });

  test('holds an instance statement for each statement of a kept detection instance node', () => {
    const table = Table.fromDocuments(rows);
    const statements = (kept: boolean) => {
      const emits = detectionEmitsOver(
        detectionEmits(
          testInterning.cached,
          detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
          gauges('errors', 'latency'),
          kept,
        ),
        table,
      );
      return [...emits.prepared, emits.combined!.projection].map((emit) => {
        const lowered = lowerNodeQuery(
          queryOf(emit),
          { timezone: 'UTC', roundTimerange: false },
          testDialect,
        );
        return {
          held: emit.arguments instanceof InstanceStatement,
          compiled: lowered.instanceStatement === null ? 'query' : 'instance statement',
          query:
            lowered.node ===
            (emit.arguments instanceof InstanceStatement ? emit.arguments.query : emit.arguments),
        };
      });
    };
    const kept = { held: true, compiled: 'instance statement', query: true };
    const built = { held: false, compiled: 'query', query: true };
    expect({ kept: statements(true), run: statements(false) }).toEqual({
      kept: [kept, kept, kept],
      run: [built, built, built],
    });
  });

  test('builds the separate statements beside a combined projection on their first read and keeps them', () => {
    const over = vi.fn((columns: readonly string[]) => gauges('errors', 'latency').over(columns));
    const emits = detectionEmitsOver(
      detectionEmits(
        testInterning.cached,
        detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
        new DetectionEmitProps(identity, over),
        true,
      ),
      Table.fromDocuments(rows),
    );
    const constructed = over.mock.calls.length;
    const first = emits.prepared;
    expect({
      size: emits.size,
      combined: emits.combined !== null,
      constructed,
      firstRead: over.mock.calls.length,
      kept: emits.prepared === first,
      statements: first.length,
      laterReads: over.mock.calls.length,
    }).toEqual({
      size: 2,
      combined: true,
      constructed: 1,
      firstRead: 2,
      kept: true,
      statements: 2,
      laterReads: 2,
    });
  });

  test('builds the separate statements of a site without a combined projection when it is constructed', () => {
    const over = vi.fn((columns: readonly string[]) => gauges('errors').over(columns));
    const emits = detectionEmitsOver(
      detectionEmits(
        testInterning.cached,
        detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
        new DetectionEmitProps(identity, over),
        true,
      ),
      Table.fromDocuments(rows),
    );
    expect({
      combined: emits.combined,
      statements: emits.prepared.length,
      reads: over.mock.calls.length,
    }).toEqual({ combined: null, statements: 1, reads: 1 });
  });

  test('rejects a table with other columns than the bound statements', () => {
    const emits = detectionEmits(
      testInterning.cached,
      detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
      gauges('errors'),
      false,
    );
    expect(() =>
      detectionEmitsOver(emits, Table.fromDocuments([{ ServiceName: 'checkout', value: 3 }])),
    ).toThrow(TypeError);
  });

  test('builds the statements of each table whose columns come from data', () => {
    const props = gauges('errors', 'latency');
    const fromData = detectionEmits(
      testInterning.cached,
      detectionEmitSource(testInterning.cached, 'threshold', true, null),
      props,
      false,
    );
    const bound = detectionEmits(
      testInterning.cached,
      detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS),
      props,
      false,
    );
    const table = Table.fromDocuments(rows);
    const run = detectionEmitsOver(fromData, table);
    const kept = detectionEmitsOver(bound, table);
    const sql = (emits: typeof run) =>
      emits.prepared.map((emit) => nodeQuerySQL(queryOf(emit)).sql);
    expect({
      rebuilt: detectionEmitsOver(fromData, table) !== run,
      combined: run.combined !== null && kept.combined !== null,
      sql: sql(run),
      combinedSQL: nodeQuerySQL(queryOf(run.combined!.projection)).sql,
      children: run.prepared.map((emit) => emit.children),
    }).toEqual({
      rebuilt: true,
      combined: true,
      sql: sql(kept),
      combinedSQL: nodeQuerySQL(queryOf(kept.combined!.projection)).sql,
      children: kept.prepared.map((emit) => emit.children),
    });
  });
});
