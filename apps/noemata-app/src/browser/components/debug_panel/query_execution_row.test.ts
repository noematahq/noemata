import { describe, expect, it } from 'vitest';
import { planId } from '@noemata/frames/shared/db/plan_id.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { queryAnalysisRequest } from './query_execution_row.ts';

const QUERY: RunQuery = {
  id: 'span-1',
  sourceSQL: 'SELECT 1',
  owner: { id: 'panel' },
  compiledSQL: 'SELECT 1',
  start: 0,
  end: 10,
  status: 'ok',
};

describe('queryAnalysisRequest', () => {
  it("builds the plan's demand and one execution row from the span", () => {
    const executed: RunQuery = {
      ...QUERY,
      planKey: 'plan-key',
      demand: '{"plan":"p","levels":[]}',
      frameId: '@opentelemetry/services',
      context: { timerangeStart: 1_000, timerangeEnd: 3_601_999, interval: '5m' },
      scannedRows: 1_200,
      scannedBytes: 64_000,
      serverElapsedMs: 42.5,
    };
    const cached: RunQuery = { ...QUERY, planKey: 'plan-key', demand: '{}' };
    expect({
      executed: queryAnalysisRequest(executed),
      cached: queryAnalysisRequest(cached),
      noPlan: queryAnalysisRequest(QUERY),
      noDemand: queryAnalysisRequest({ ...QUERY, planKey: 'plan-key' }),
    }).toEqual({
      executed: {
        request: {
          plan: planId('plan-key'),
          demand: '{"plan":"p","levels":[]}',
          execution: {
            plan: planId('plan-key'),
            bucket_seconds: 300,
            window_seconds: 3_600,
            frame_id: '@opentelemetry/services',
            count: 1,
            read_rows: 1_200,
            read_bytes: 64_000,
            server_ms: 42.5,
          },
          referenceTime: 3_601_999,
        },
      },
      cached: {
        request: {
          plan: planId('plan-key'),
          demand: '{}',
          execution: {
            plan: planId('plan-key'),
            bucket_seconds: 0,
            window_seconds: 0,
            count: 1,
            read_rows: 0,
            read_bytes: 0,
            server_ms: 0,
          },
          referenceTime: null,
        },
      },
      noPlan: { missing: 'plan' },
      noDemand: { missing: 'demand' },
    });
  });
});
