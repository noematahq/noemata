import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type NodeAccounting,
  type NodeAccountingReport,
} from '@noemata/sql/node_accounting.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { playOccurrences } from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx?.dispose();
});

const DETECTION: DetectionThreshold = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'count()',
  alert: { levels: { warning: { enter: { above: 2 }, leave: { below: 2 } } } },
  attributes: { 'subject.type': { literal: 'service' } },
};

/** What node accounting reports for one occurrence. */
interface OccurrenceWork {
  constructions: number;
  /**
   * Statement compiles, those of an instance statement, those that returned
   * a kept result, and the statements over inline tables that skipped the
   * compile.
   */
  compiles: { calls: number; instance: number; kept: number; inline: number };
}

/** The work of `report`'s occurrence. */
function occurrenceWork(report: NodeAccountingReport): OccurrenceWork {
  /** The calls of `name` on every node class, and those that computed their result. */
  const method = (name: string) =>
    report.methods
      .filter((entry) => entry.method === name)
      .reduce(
        (total, entry) => ({
          calls: total.calls + entry.calls,
          computed: total.computed + entry.computed,
        }),
        { calls: 0, computed: 0 },
      );
  const built = method('compileStatement');
  const instance = method('compileInstanceStatement');
  return {
    constructions: report.summary.constructions,
    compiles: {
      calls: built.calls + instance.calls,
      instance: instance.calls,
      kept: built.calls - built.computed + instance.calls - instance.computed,
      inline: method('inlineStatement').calls,
    },
  };
}

describe('workflow statement reuse on chDB', () => {
  test('an occurrence after the first runs the prepared forms of its emit, transition and projection statements', async () => {
    const counts = Array.from({ length: 5 }, (_, index) => ({
      checkout: index % 2 === 0 ? 3 : 1,
      cart: 1,
      frontend: index % 3 === 0 ? 4 : 1,
    }));
    const work: OccurrenceWork[] = [];
    let accounting: NodeAccounting | null = null;
    const finish = () => {
      if (accounting !== null) {
        work.push(occurrenceWork(accounting.report()));
        disableNodeAccounting();
        accounting = null;
      }
    };
    try {
      await playOccurrences({
        ctx,
        name: 'statement_reuse',
        execute: { threshold: DETECTION },
        script: counts,
        spans: (entry, window) =>
          Object.entries(entry).flatMap(([service, count]) =>
            Array.from({ length: count }, (_, at) => ({
              service,
              name: `op-${at}`,
              kind: 'server' as const,
              startMs: Date.parse(window.from) + 1000 * (at + 1),
              durationMs: 5,
              status: 'ok' as const,
            })),
          ),
        beforeOccurrence: (index) => {
          finish();
          // The first occurrence compiles the workflow's statements.
          if (index >= 1) {
            accounting = enableNodeAccounting();
          }
        },
      });
    } finally {
      finish();
    }
    // The evaluation, the two emit statements, the transition statement and
    // the two alert projections are bound once, when the detection is built,
    // as instance statements, and every later occurrence runs their prepared
    // forms and builds no node.
    const occurrence: OccurrenceWork = {
      constructions: 0,
      compiles: { calls: 6, instance: 6, kept: 6, inline: 0 },
    };
    expect(work).toEqual([occurrence, occurrence, occurrence, occurrence]);
  }, 300_000);
});
