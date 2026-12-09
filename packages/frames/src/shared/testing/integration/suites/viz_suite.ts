import { describe, expect, it } from 'vitest';
import { MINUTE_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import {
  CANONICAL_DATASET,
  flattenSpans,
  spanBatch,
  TRACE_TREE_DATASET,
  traceServiceEdges,
  traceServiceNodes,
} from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { inCanonicalWindow } from '../helpers/canonical_window.ts';
import { elementProps } from '../helpers/element_readers.ts';
import { withFrame } from '../helpers/scenario.ts';
import { findOneByType } from '../helpers/snapshot.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/** A comparison offset of the canonical window's width. */
const ONE_HOUR_EARLIER = { value: -1, unit: 'hours' } as const;

interface TreemapNode {
  id: string;
  value: number;
  children?: TreemapNode[];
}

/** Collect leaf `{ id, value }` from a treemap hierarchy, sorted by id. */
function treemapLeaves(node: TreemapNode): { id: string; value: number }[] {
  if (!node.children || node.children.length === 0) {
    return node.id === 'root' ? [] : [{ id: node.id, value: node.value }];
  }
  return node.children.flatMap(treemapLeaves).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Visualization blocks fed real query results: waterfall, graph, treemap, and
 * stat. Each reads its data columns by alias, so the SQL aliases must match
 * the block's props.
 */
export function runVizSuite(get: GetSuiteContext): void {
  describe('visualization blocks', () => {
    it('renders a trace waterfall whose bar durations match the spans', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/waterfall': {
              from: {
                // Emit epoch-ms as floats so the reducer's `new Date(...)`
                // parses them; bar duration = (end - start) = the span duration.
                '@expr/query':
                  `SELECT toFloat64(toUnixTimestamp64Milli(Timestamp)) AS spanStart, ` +
                  `toFloat64(toUnixTimestamp64Milli(Timestamp)) + Duration / 1000000 AS spanEnd, ` +
                  `SpanId AS spanId, SpanName AS spanTitle, ParentSpanId AS parentSpanId ` +
                  `FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              x1: 'spanStart',
              x2: 'spanEnd',
              y: 'spanId',
              label: 'spanTitle',
              parent_id: 'parentSpanId',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const events = elementProps(snapshot, '@element/waterfall').events as {
            duration: number;
          }[];
          expect(events).toHaveLength(CANONICAL_DATASET.spans.length);
          expect(events.map((event) => event.duration).sort((a, b) => a - b)).toEqual(
            CANONICAL_DATASET.spans.map((span) => span.durationMs).sort((a, b) => a - b),
          );
        },
      );
    });

    it('nests a waterfall by parent span id from a real trace', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/waterfall': {
              from: {
                '@expr/query':
                  `SELECT toFloat64(toUnixTimestamp64Milli(Timestamp)) AS spanStart, ` +
                  `toFloat64(toUnixTimestamp64Milli(Timestamp)) + Duration / 1000000 AS spanEnd, ` +
                  `SpanId AS spanId, SpanName AS spanTitle, ParentSpanId AS parentSpanId ` +
                  `FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              x1: 'spanStart',
              x2: 'spanEnd',
              y: 'spanId',
              label: 'spanTitle',
              parent_id: 'parentSpanId',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(TRACE_TREE_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const allSpans = flattenSpans(TRACE_TREE_DATASET.spans);
          const events = elementProps(snapshot, '@element/waterfall').events as {
            parentId: string | null;
            header: { label: string };
          }[];
          // Every span renders; only the roots have no parent.
          expect(events).toHaveLength(allSpans.length);
          expect(events.filter((event) => event.parentId !== null)).toHaveLength(
            allSpans.length - TRACE_TREE_DATASET.spans.length,
          );
          // Labels come from the mapped column, not the placeholder an
          // unbound `label` would leave behind.
          expect(new Set(events.map((event) => event.header.label))).toEqual(
            new Set(allSpans.map((span) => span.name)),
          );
        },
      );
    });

    it('renders a service→operation graph (nodes + edges)', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/graph': {
              from: {
                '@expr/query': `SELECT ServiceName AS source, SpanName AS target, count(*) AS cnt FROM ${data.tableName('traces')} GROUP BY ServiceName, SpanName`,
              },
              source: 'source',
              target: 'target',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const props = elementProps(snapshot, '@element/graph');
          const edges = props.edges as { from: string; to: string }[];
          const nodes = props.nodes as Map<string, unknown>;

          const pairs = new Set(
            CANONICAL_DATASET.spans.map((span) => `${span.service} ${span.name}`),
          );
          const nodeIds = new Set<string>();
          for (const span of CANONICAL_DATASET.spans) {
            nodeIds.add(span.service);
            nodeIds.add(span.name);
          }
          expect(edges).toHaveLength(pairs.size);
          expect(nodes.size).toBe(nodeIds.size);
        },
      );
    });

    it('renders a caller→callee service graph from a nested trace', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/graph': {
              // Self-join children to parents on ParentSpanId so each edge is a
              // real caller→callee relationship rather than a co-occurrence.
              from: {
                '@expr/query':
                  `SELECT t.ServiceName AS source, c.ServiceName AS target, count(*) AS cnt ` +
                  `FROM ${data.tableName('traces')} AS c ` +
                  `INNER JOIN ${data.tableName('traces')} AS t ON c.ParentSpanId = t.SpanId ` +
                  `GROUP BY source, target`,
              },
              source: 'source',
              target: 'target',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(TRACE_TREE_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const props = elementProps(snapshot, '@element/graph');
          const edges = props.edges as { from: string; to: string }[];
          const nodes = props.nodes as Map<string, unknown>;

          expect(edges).toHaveLength(traceServiceEdges(TRACE_TREE_DATASET.spans).size);
          expect(nodes.size).toBe(traceServiceNodes(TRACE_TREE_DATASET.spans).size);
        },
      );
    });

    it('renders a treemap of spans grouped by service and operation', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/treemap': {
              from: {
                '@expr/query': `SELECT ServiceName, SpanName, count(*) AS cnt FROM ${data.tableName('traces')} GROUP BY ServiceName, SpanName`,
              },
              group: ['ServiceName', 'SpanName'],
              value: 'cnt',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const root = elementProps(snapshot, '@element/treemap').root as TreemapNode;
          const pairCounts = new Map<string, number>();
          for (const span of CANONICAL_DATASET.spans) {
            const id = `root/${span.service}/${span.name}`;
            pairCounts.set(id, (pairCounts.get(id) ?? 0) + 1);
          }
          const expected = [...pairCounts.entries()]
            .map(([id, value]) => ({ id, value }))
            .sort((a, b) => a.id.localeCompare(b.id));
          expect(treemapLeaves(root)).toEqual(expected);
        },
      );
    });

    it('renders a waffle of operations grouped by service, colored by span count', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/waffle': {
              from: {
                '@expr/query': `SELECT ServiceName, SpanName, count(*) AS cnt FROM ${data.tableName('traces')} GROUP BY ServiceName, SpanName`,
              },
              entity: 'SpanName',
              group: 'ServiceName',
              color: 'cnt',
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const props = elementProps(snapshot, '@element/waffle');
          const cells = props.cells as { entity: string; group: string | null }[];
          const pairs = new Set(
            CANONICAL_DATASET.spans.map((span) => `${span.service}/${span.name}`),
          );
          expect(new Set(cells.map((cell) => `${cell.group}/${cell.entity}`))).toEqual(pairs);
          expect(props.totalCount).toBe(pairs.size);
          expect(props.colorKind).toBe('numeric');
        },
      );
    });

    // A `@block/stat` reading one `@expr/paired_query` end to end: a bucketed
    // query folds each metric's whole-window reading (its `window` grain) and
    // its per-bucket series into one `foreground`/`background` column, so the
    // stat takes its headline from `window` and its sparkline from `series`
    // — authoring only `from` + `value`. Seed the previous window so the
    // background has data of its own.
    it('renders a stat whose paired query supplies both grains and a background', async () => {
      const previousSpans = [5, 5, 5];
      const previous = spanBatch({
        service: 'prev',
        startMs: WINDOW_START_MS - 30 * MINUTE_MS,
        stepMs: MINUTE_MS,
        durationsMs: previousSpans,
      });
      const shiftBackground = {
        background: { timerange: { transform: { shift: 'previous_period' } } },
      } as const;
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          await data.ingest(previous);
          // The paired queries bind in a child scope so the canonical window is
          // already in theirs — a sibling `extend` entry isn't.
          const snapshot = await harness.settle(
            inCanonicalWindow(
              {
                '@block/context': {
                  extend: {
                    // One expression, both grains: a bucketed paired query
                    // folds the whole-window reading in beside the buckets.
                    totals: {
                      '@expr/paired_query': {
                        from: data.tableName('traces'),
                        select: { Spans: 'count(*)' },
                        resolution: 'low',
                        ...shiftBackground,
                      },
                    },
                  },
                  block: {
                    '@block/stat': {
                      title: 'Total spans',
                      from: 'totals',
                      value: 'Spans',
                      series: { mark: 'area' },
                      label: 'vs 1 hour ago',
                    },
                  },
                },
              },
              ONE_HOUR_EARLIER,
            ),
          );
          expect(harness.errors).toEqual([]);

          // The whole-window pair: this window's spans against the shifted one.
          const stat = findOneByType(snapshot, '@element/stat');
          expect(Number(stat.props?.value)).toBe(CANONICAL_DATASET.spans.length);
          expect(stat.props?.label).toBe('vs 1 hour ago');
          expect(stat.props?.background).toMatchObject({ value: previousSpans.length });

          // The sparkline draws both halves: background first, then foreground.
          const plot = findOneByType(snapshot, '@element/plot');
          const marks = plot.props?.marks as { mark: Record<string, { opacity?: number }> }[];
          expect(marks).toHaveLength(2);
          expect(marks.map((entry) => Object.keys(entry.mark)[0])).toEqual(['areaY', 'areaY']);
          expect(marks[0]!.mark.areaY?.opacity).toBe(0.4);
          expect(marks[1]!.mark.areaY?.opacity).toBeUndefined();
        },
      );
    });
  });
}
