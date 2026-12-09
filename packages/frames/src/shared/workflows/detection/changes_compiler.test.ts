import { float64, timestamp, TimeUnit, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import type { DetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { TIME_BUCKET } from '../../db/frame_runtime.ts';
import { evaluateRunBothWays } from '../runtime/testing/evaluate_run_both_ways.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { workflowInstanceOf } from '../../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { detectNode } from './detect_node.ts';

const MINUTE = 60_000;
const WINDOW = {
  from: '2026-08-30T12:00:00.000Z',
  to: '2026-08-30T12:05:00.000Z',
  interval_ms: 5 * MINUTE,
};

/** 24 five-minute buckets per service ending at the window end; `checkout` steps up at bucket 16. */
function series(): Table {
  const end = Date.parse(WINDOW.to);
  const buckets: Date[] = [];
  const services: string[] = [];
  const values: number[] = [];
  for (let t = 0; t < 24; t += 1) {
    for (const service of ['checkout', 'cart']) {
      buckets.push(new Date(end - (24 - t) * 5 * MINUTE));
      services.push(service);
      values.push((service === 'checkout' && t >= 16 ? 400 : 100) + (t % 3) * 0.5);
    }
  }
  return Table.fromArrays(
    { [TIME_BUCKET]: buckets, ServiceName: services, changes_value: values },
    {
      types: {
        [TIME_BUCKET]: timestamp(TimeUnit.MILLISECOND),
        ServiceName: utf8(),
        changes_value: float64(),
      },
    },
  );
}

const DETECTION: DetectionChanges = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'quantile(0.95)(DurationMs)',
  window: '2h',
  kinds: ['step'],
};

function changesDetection(changes: DetectionChanges) {
  const workflow = WorkflowNode.of(
    {
      enabled: true,
      title: 'Changes',
      schedule: false,
      execute: { changes },
    },
    { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  const { execute } = workflow.source;
  if (!('detect' in execute)) {
    throw new Error('expected a detection');
  }
  return detectNode({
    instance: workflowInstanceOf(workflow),
    detection: execute.detect,
    then: {},
  });
}

const engine = createMockDBEngine({ query: async () => series() });

describe('@expr/changes_detect evaluation', () => {
  test('evaluate() gives the stream value with the same records and cursors, once per read', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: changesDetection(DETECTION),
      engine,
      window: WINDOW,
      serialize: (value) => (value as Table).numRows,
    });
    const [streamed, evaluated] = reads;
    expect({
      outcome,
      same: evaluated,
      batches: streamed!.emits.length,
      checkpoints: streamed!.persisted.length,
    }).toEqual({
      // The `checkout` step change.
      outcome: { value: 1 },
      same: streamed,
      batches: 1,
      checkpoints: 1,
    });
  });

  test('evaluate() fails like the stream for a reserved group name and emits nothing', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: changesDetection({ ...DETECTION, group_by: 'change_boundary' }),
      engine,
      window: WINDOW,
    });
    expect({ failed: 'error' in outcome, reads }).toEqual({
      failed: true,
      reads: [
        { logs: [], emits: [], persisted: [] },
        { logs: [], emits: [], persisted: [] },
      ],
    });
  });
});
