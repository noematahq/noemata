import { SeverityNumber } from '@opentelemetry/api-logs';
import { describe, expect, it } from 'vitest';
import { testWorkflowView } from '@noemata/frames/shared/testing/workflow_view.ts';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import type { WorkflowRunFinished } from './workflow_run_record.ts';
import { workflowRunRecord } from './workflow_run_record.ts';

const finished: WorkflowRunFinished = {
  runId: 'sched-wf-1',
  workflowRef: '@frames/@noemata/detectors.workflows.json#server_api_errors',
  workflowHash: 'h'.repeat(64),
  trigger: { schedule: { occurrence: '2026-09-09T12:05:00.000Z', phaseMs: 90_000 } },
  view: await testWorkflowView('@noemata', {
    '@frames/@noemata/index.frame.json': { view: { tables: {} } },
  }),
  startedAt: 1_000,
  finishedAt: 2_500,
  steps: 1,
  evaluatedRows: 4,
  status: { completed: {} },
};

describe('workflowRunRecord', () => {
  it('describes a completed run at info severity, with the workflow identity on the record', () => {
    expect(workflowRunRecord(finished)).toEqual({
      timestamp: 2_500,
      severityNumber: SeverityNumber.INFO,
      severityText: 'INFO',
      eventName: 'noemata.workflow.run',
      body: 'Workflow @frames/@noemata/detectors.workflows.json#server_api_errors completed 1 step in 1.5s',
      attributes: {
        'noemata.workflow.ref': '@frames/@noemata/detectors.workflows.json#server_api_errors',
        'noemata.workflow.hash': 'h'.repeat(64),
        'noemata.workflow.run_id': 'sched-wf-1',
        'noemata.workflow.occurrence': '2026-09-09T12:05:00.000Z',
        'noemata.event.id': expect.stringMatching(/^[0-9a-f]{64}$/),
        'noemata.workflow.frame_id': '@noemata',
        'noemata.workflow.route': '@noemata',
        'run.outcome': 'completed',
        'run.trigger': 'schedule',
        'run.phase_ms': 90_000,
        'run.duration_ms': 1_500,
        'run.evaluated_rows': 4,
        'run.steps': 1,
      },
    });
  });

  it('carries the failing step and message at error severity', () => {
    const record = workflowRunRecord({
      ...finished,
      view: emptyViewInstance(TEST_NODE_HOST),
      evaluatedRows: null,
      status: { failed: { stepIndex: 0, message: 'Table not found' } },
    });
    expect(record.severityNumber).toBe(SeverityNumber.ERROR);
    expect(record.body).toBe(
      'Workflow @frames/@noemata/detectors.workflows.json#server_api_errors failed at step 0 after 1.5s: Table not found',
    );
    expect(record.attributes).toMatchObject({
      'run.outcome': 'failed',
      'run.failed_step': 0,
      'run.error': 'Table not found',
    });
    expect(record.attributes).not.toHaveProperty('noemata.workflow.frame_id');
    expect(record.attributes).not.toHaveProperty('run.evaluated_rows');
  });

  it('gives each outcome of one run its own event id', () => {
    const aborted = workflowRunRecord({ ...finished, status: { aborted: {} } });
    expect(aborted.severityNumber).toBe(SeverityNumber.WARN);
    expect(aborted.attributes!['noemata.event.id']).not.toBe(
      workflowRunRecord(finished).attributes!['noemata.event.id'],
    );
    expect(workflowRunRecord(finished).attributes!['noemata.event.id']).toBe(
      workflowRunRecord(finished).attributes!['noemata.event.id'],
    );
  });
});
