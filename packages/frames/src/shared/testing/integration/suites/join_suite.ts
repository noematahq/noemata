import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import {
  MINUTE_MS,
  WINDOW_DURATION_MS,
  WINDOW_END_MS,
  WINDOW_START_MS,
} from '../fixtures/clock.ts';
import {
  CANONICAL_DATASET,
  spanBatch,
  TRACE_TREE_DATASET,
  traceServiceEdges,
} from '../fixtures/datasets.ts';
import { tracesScalarFrame, tracesViewFrame } from '../fixtures/frames.ts';
import { createFrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

type QueryBody = Parameters<typeof probe>[0];

/**
 * Joins end-to-end. The first group runs each scenario in both query forms —
 * the declarative `@expr/query` (a top-level `inner_join` / … key, routed
 * through the full pipeline: instruction → embedded-expression lift → compile →
 * planner → execution) AND the equivalent raw SQL — and asserts identical rows,
 * so the structured path is verified to match the raw path it compiles down to.
 * The second group pins how a nested-query join target inherits (or escapes) the
 * active time range, which raw SQL can't express.
 */
export function runJoinSuite(get: GetSuiteContext): void {
  describe('joins (structured ≡ raw)', () => {
    it('self-joins children to parents to derive caller→callee edges', async () => {
      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(TRACE_TREE_DATASET);
        const traces = data.tableName('traces');
        const harness = await createFrameHarness(engine, tracesViewFrame(traces));
        try {
          const check = async (form: string, query: QueryBody): Promise<void> => {
            const snapshot = await harness.settle(probe(query));
            expect(harness.errors, form).toEqual([]);
            const rows = tableToRows(readProbeValue<Table>(snapshot), {
              columns: ['source', 'target'],
              sortBy: ['source', 'target'],
            });
            const edges = new Set(rows.map((row) => `${row.source}→${row.target}`));
            expect(edges, form).toEqual(traceServiceEdges(TRACE_TREE_DATASET.spans));
          };

          await check('structured', {
            '@expr/query': {
              from: traces,
              as: 'c',
              inner_join: { from: traces, as: 't', on: 'c.ParentSpanId = t.SpanId' },
              select: [{ as: { source: 't.ServiceName' } }, { as: { target: 'c.ServiceName' } }],
              group_by: ['source', 'target'],
            },
          });
          await check('raw', {
            '@expr/query':
              `SELECT t.ServiceName AS source, c.ServiceName AS target ` +
              `FROM ${traces} AS c INNER JOIN ${traces} AS t ON c.ParentSpanId = t.SpanId ` +
              `GROUP BY source, target`,
          });
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });

    it('joins onto a nested-query target (a derived table)', async () => {
      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const traces = data.tableName('traces');
        const harness = await createFrameHarness(engine, tracesViewFrame(traces));
        try {
          const totals = new Map<string, number>();
          for (const span of CANONICAL_DATASET.spans) {
            totals.set(span.service, (totals.get(span.service) ?? 0) + 1);
          }
          const expected = [...totals.keys()]
            .sort()
            .map((service) => ({ Service: service, Total: totals.get(service) }));

          const check = async (form: string, query: QueryBody): Promise<void> => {
            const snapshot = await harness.settle(probe(query));
            expect(harness.errors, form).toEqual([]);
            expect(
              tableToRows(readProbeValue<Table>(snapshot), {
                columns: ['Service', 'Total'],
                sortBy: ['Service'],
              }),
              form,
            ).toEqual(expected);
          };

          const subquery = `SELECT ServiceName AS Svc, count(*) AS Total FROM ${traces} GROUP BY ServiceName`;
          await check('structured', {
            '@expr/query': {
              from: traces,
              as: 's',
              inner_join: {
                from: { '@expr/query': subquery },
                as: 'agg',
                on: 's.ServiceName = agg.Svc',
              },
              select: [{ as: { Service: 's.ServiceName' } }, { as: { Total: 'any(agg.Total)' } }],
              group_by: ['Service'],
            },
          });
          await check('raw', {
            '@expr/query':
              `SELECT s.ServiceName AS Service, any(agg.Total) AS Total ` +
              `FROM ${traces} AS s INNER JOIN (${subquery}) AS agg ON s.ServiceName = agg.Svc ` +
              `GROUP BY Service`,
          });
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });

    it('resolves a view-level scalar referenced in an ON predicate', async () => {
      const { engine, createDataset, conventions } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const traces = data.tableName('traces');
        // `DurationValue` is a view scalar (aliasing `Duration`), not a physical
        // column. Referencing it in `on` only works if the compiler injects the
        // binding for ON exactly as it does for WHERE/SELECT — and it must do so
        // for both the structured `on` and the equivalent raw SQL.
        const minMs = 100;
        const min = conventions.durationValue(minMs);
        const expected = CANONICAL_DATASET.spans.filter((span) => span.durationMs >= minMs).length;
        const harness = await createFrameHarness(engine, tracesScalarFrame(traces));
        try {
          const check = async (form: string, query: QueryBody): Promise<void> => {
            const snapshot = await harness.settle(probe(query));
            expect(harness.errors, form).toEqual([]);
            const rows = tableToRows(readProbeValue<Table>(snapshot), { columns: ['n'] });
            expect(Number(rows[0].n), form).toBe(expected);
          };

          const distinctServices = `SELECT DISTINCT ServiceName AS Svc FROM ${traces}`;
          await check('structured', {
            '@expr/query': {
              from: traces,
              as: 's',
              inner_join: {
                from: { '@expr/query': distinctServices },
                as: 'd',
                on: {
                  sql: 's.ServiceName = d.Svc AND DurationValue >= {min:UInt64}',
                  parameters: { min },
                },
              },
              select: [{ as: { n: 'count()' } }],
            },
          });
          await check('raw', {
            '@expr/query': {
              sql:
                `SELECT count() AS n FROM ${traces} AS s ` +
                `INNER JOIN (${distinctServices}) AS d ` +
                `ON s.ServiceName = d.Svc AND DurationValue >= {min:UInt64}`,
              parameters: { min },
            },
          });
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });
  });

  describe('join targets (time-binding)', () => {
    it('scopes a nested @expr/query join target to the active window', async () => {
      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        // Five spans inside the active window; three an hour before it.
        const recent = spanBatch({
          service: 'svc',
          startMs: WINDOW_START_MS + 5 * MINUTE_MS,
          stepMs: MINUTE_MS,
          durationsMs: [10, 10, 10, 10, 10],
        });
        const earlier = spanBatch({
          service: 'svc',
          startMs: WINDOW_START_MS - WINDOW_DURATION_MS + 5 * MINUTE_MS,
          stepMs: MINUTE_MS,
          durationsMs: [10, 10, 10],
        });
        const inWindow = recent.spans.length;
        const total = recent.spans.length + earlier.spans.length;
        await data.ingest(earlier);
        await data.ingest(recent);
        const traces = data.tableName('traces');
        const harness = await createFrameHarness(engine, tracesViewFrame(traces));

        const window = { start: WINDOW_START_MS, end: WINDOW_END_MS };
        const settleCount = async (label: string, body: QueryBody): Promise<number> => {
          const snapshot = await harness.settle({
            '@block/context': {
              extend: { _timerange: { '@expr/literal': window } },
              block: probe(body),
            },
          });
          expect(harness.errors, label).toEqual([]);
          return Number(tableToRows(readProbeValue<Table>(snapshot), { columns: ['c'] })[0].c);
        };

        try {
          // Baseline: a window-less query sees every row, so the out-of-window
          // batch is genuinely present in the table.
          const all = await settleCount('all', {
            '@expr/unbound_query': `SELECT count(*) AS c FROM ${traces}`,
          });

          // Anchor one row, then CROSS JOIN a nested `@expr/query` that counts
          // traces. The nested query inherits the active window through the same
          // per-level context that scopes the top-level `from`, so it counts only
          // the in-window batch — not the earlier rows the baseline saw.
          const joined = await settleCount('joined', {
            '@expr/query': {
              from: { '@expr/query': 'SELECT 1 AS one' },
              as: 'anchor',
              cross_join: {
                from: { '@expr/query': `SELECT count(*) AS c FROM ${traces}` },
                as: 'agg',
              },
              select: [{ as: { c: 'agg.c' } }],
            },
          });

          expect(all).toBe(total);
          expect(joined).toBe(inWindow);
          expect(joined).toBeLessThan(all);
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });
  });
}
