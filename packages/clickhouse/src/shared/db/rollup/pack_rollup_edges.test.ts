import { expect, it } from 'vitest';
import { splitVariantName } from '@noemata/frames/shared/db/resources/declared_resources.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import {
  outcome,
  PACK_OCCURRENCE_END,
  PackRouting,
  packFilesWithRollups,
} from '../../testing/pack_routing.ts';

const HOUR = 3_600_000;
/** The window edges each read takes off the aligned window, in milliseconds. */
const EDGES = { none: [0, 0], start: [17_000, 0], end: [0, 23_000], both: [17_000, 23_000] };

/**
 * Reads the declared measures of every pack rollup entry, by name, from the
 * view table that declares them, with every pack rollup installed: over four
 * hours of whole hour buckets, and with each end of the window inside a
 * bucket. A read that routes for the aligned window routes for every edge
 * shape, with raw rows for the edges it has.
 */
it(
  'reads each pack rollup by its measure names at every window edge',
  { timeout: 60_000 },
  async () => {
    using routing = await PackRouting.create(packFilesWithRollups());
    const { tables } = await routing.store.resourceDeclarations();
    const entries = new Map<string, { table: string; measures: string[] }>();
    for (const declaration of [...tables.values()].flat()) {
      if (!('rollup' in declaration.resource)) {
        continue;
      }
      const { entry } = splitVariantName(declaration.name);
      entries.set(entry, {
        table: declaration.table,
        measures: declaration.resource.rollup.measures.flatMap((measure) =>
          typeof measure === 'string' ? [measure] : [],
        ),
      });
    }
    const instances = new Map<string, Promise<ViewInstanceNode>>();
    const summary: Record<string, Record<string, string>> = {};
    const inconsistent: string[] = [];
    for (const [entry, { table, measures }] of [...entries].toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const [frame, alias] = table.split('#') as [string, string];
      let instance = instances.get(frame);
      if (instance === undefined) {
        instance = routing.store
          .resolveResourceInvocation(frame)
          .then((invocation) => new ViewInstanceNode(invocation, null, TEST_NODE_HOST));
        instances.set(frame, instance);
      }
      const view = await instance;
      const relation = view.invocation.parameterized.relations.get(alias);
      // Measures declared under `as` are not names of the view table.
      const names = measures.filter((name) => relation?.scalars.has(name));
      const key = entry.slice('@frames/'.length);
      if (names.length === 0) {
        summary[key] = { none: 'no declared measure is a name of the view table' };
        continue;
      }
      const query = structuredQueryToNode({
        select: ['_time_bucket', ...names],
        from: alias,
        group_by: ['_time_bucket'],
      });
      const reads = Object.fromEntries(
        Object.entries(EDGES).map(([edges, [left, right]]) => {
          const context = {
            timerange: {
              start: PACK_OCCURRENCE_END - 4 * HOUR + left!,
              end: PACK_OCCURRENCE_END - right!,
            },
            interval: { value: 1, unit: 'hours' as const },
            resolution: { interval: { value: 1, unit: 'hours' as const } },
          };
          try {
            return [
              edges,
              outcome(routing.compiler.compileStatement(view, query, context).resources.uses),
            ];
          } catch (error) {
            return [edges, `error: ${(error as Error).message.split('\n')[0]}`];
          }
        }),
      );
      summary[key] = reads;
      if (
        reads.none!.startsWith('read ') &&
        Object.entries(reads).some(([edges, read]) => !read.includes(`edges ${edges}`))
      ) {
        inconsistent.push(key);
      }
    }
    expect(inconsistent).toEqual([]);
    expect(summary).toMatchSnapshot();
  },
);
