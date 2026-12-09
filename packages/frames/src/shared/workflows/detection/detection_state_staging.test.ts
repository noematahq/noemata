import { expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import {
  decodeStepValue,
  encodeStagedStepValue,
  encodeStepValue,
} from '../runtime/step_value_codec.ts';
import { workflowRunFixture } from '../runtime/testing/workflow_run_fixture.ts';
import { AlertStateStaging } from './alert_state_staging.ts';
import { changesStateStaging } from './changes_compiler.ts';
import { ALERT_RETIREMENT_EVALUATION_KEY, ALERT_STATE_KEY } from './alert_state.ts';
import { CHANGES_STATE_KEY } from './changes_cursor.ts';

test('detector checkpoints omit provenance while preserving rows, metadata and public outputs', () => {
  const table = Table.fromArrays({ service: ['checkout'], value: [12] })
    .withColumnMeta({ value: { label: 'Requests', unit: 'requests' } })
    .withTimeContext({
      window: { start: 0, end: 60_000 },
      effective: { start: 0, end: 60_000 },
      timezone: 'UTC',
      shiftMs: 0,
    })
    .withSource({
      memory: { sources: [] },
    });
  const retirement = table.slice(0, 0);
  const alert = new AlertStateStaging(
    {
      threshold: {
        from: 'requests',
        value: 'value',
        alert: { levels: { warning: { above: 10 } } },
      },
    },
    null,
    [],
  );
  const result = {
    state: table,
    output: table,
    transitions: table,
    retirement: { evaluation: retirement, workflowFrame: null },
  };
  const alertWrites = alert.state(result);
  const changes = changesStateStaging();
  const writes = {
    ...alertWrites,
    ...changes.state({ state: table, output: table }, workflowRunFixture()),
  };
  const encoded = encodeStagedStepValue(writes, encodeStepValue(table));
  if (!('entries' in encoded)) {
    throw new Error('Expected staged state entries');
  }
  const restored = Object.fromEntries(
    [ALERT_STATE_KEY, ALERT_RETIREMENT_EVALUATION_KEY, CHANGES_STATE_KEY].map((key) => {
      const value = decodeStepValue(encoded.entries[key]!);
      expect(value).toBeInstanceOf(Table);
      const restored = value as Table;
      return [
        key,
        { rows: restored.toRecords(), meta: restored.meta, columnMeta: restored.columnMeta },
      ];
    }),
  );
  expect(restored).toEqual({
    [ALERT_STATE_KEY]: {
      rows: table.toRecords(),
      meta: { time: table.meta.time },
      columnMeta: table.columnMeta,
    },
    [ALERT_RETIREMENT_EVALUATION_KEY]: {
      rows: [],
      meta: { time: retirement.meta.time },
      columnMeta: retirement.columnMeta,
    },
    [CHANGES_STATE_KEY]: {
      rows: table.toRecords(),
      meta: { time: table.meta.time },
      columnMeta: table.columnMeta,
    },
  });
  expect(alert.output!(result)).toBe(table);
  expect(changes.output!({ state: table, output: table })).toBe(table);
  expect(table.source).toEqual({ memory: { sources: [] } });
});
