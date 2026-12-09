import { describe, expect, it } from 'vitest';
import {
  DEMANDS_SQL,
  EXECUTIONS_SQL,
  fetchAnalyzeInputs,
  type AnalyzeQueryRunner,
} from './resource_analyze_inputs.ts';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 0, 2);

describe('fetchAnalyzeInputs', () => {
  it('reads demands and executions over the window', async () => {
    const calls: { sql: string; start: number; end: number }[] = [];
    const run: AnalyzeQueryRunner = (sql, { start, end }) => {
      calls.push({ sql, start, end });
      return Promise.resolve(
        sql === DEMANDS_SQL
          ? [{ Plan: 'p1', Demand: '{"plan":"p1","levels":[]}' }]
          : [
              {
                Plan: 'p1',
                BucketSeconds: 60,
                WindowSeconds: 3600,
                FrameId: '@opentelemetry/services',
                WorkflowRef: '',
                Executions: '12',
                ReadRows: '1200',
                ReadBytes: '64000',
                ServerMs: 85.5,
              },
              {
                Plan: 'p1',
                BucketSeconds: 60,
                WindowSeconds: 3600,
                FrameId: '',
                WorkflowRef: '@frames/a.workflows.json#w',
                Executions: '1',
                ReadRows: '100',
                ReadBytes: '5000',
                ServerMs: 7,
              },
            ],
      );
    };
    const inputs = await fetchAnalyzeInputs(run, 24 * HOUR, NOW, new AbortController().signal);
    expect({ calls, inputs }).toEqual({
      calls: [
        { sql: DEMANDS_SQL, start: NOW - 24 * HOUR, end: NOW },
        { sql: EXECUTIONS_SQL, start: NOW - 24 * HOUR, end: NOW },
      ],
      inputs: {
        demands: [{ plan: 'p1', demand: '{"plan":"p1","levels":[]}' }],
        executions: [
          {
            plan: 'p1',
            bucket_seconds: 60,
            window_seconds: 3600,
            frame_id: '@opentelemetry/services',
            count: 12,
            read_rows: 1200,
            read_bytes: 64000,
            server_ms: 85.5,
          },
          {
            plan: 'p1',
            bucket_seconds: 60,
            window_seconds: 3600,
            workflow: '@frames/a.workflows.json#w',
            count: 1,
            read_rows: 100,
            read_bytes: 5000,
            server_ms: 7,
          },
        ],
      },
    });
  });
});
