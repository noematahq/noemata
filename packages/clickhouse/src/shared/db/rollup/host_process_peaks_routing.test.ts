import { expect, it } from 'vitest';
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

/**
 * Compiles the process page's memory and open-files chart queries and a
 * combined peak query with the page's host and executable filters. With every
 * pack rollup installed, the 24-hour window reads `host_process_peaks` at
 * 5-minute resolution.
 */
it('reads the process page peak charts from host_process_peaks', async () => {
  using routing = await PackRouting.create(packFilesWithRollups());
  const { tables } = await routing.store.resourceDeclarations();
  const declaration = [...tables.values()]
    .flat()
    .find((candidate) => candidate.name.includes('#host_process_peaks'))!;
  const view = new ViewInstanceNode(
    await routing.store.resolveResourceInvocation(declaration.table.split('#')[0]!),
    null,
    TEST_NODE_HOST,
  );
  const context = {
    timerange: { start: PACK_OCCURRENCE_END - 24 * HOUR, end: PACK_OCCURRENCE_END },
    interval: { value: 5, unit: 'minutes' as const },
    resolution: { interval: { value: 5, unit: 'minutes' as const } },
  };
  const read = (select: string[], metrics: string, groupBy: string[]) => {
    const query = structuredQueryToNode({
      select: [...groupBy, ...select],
      from: 'host_processes',
      where: `HostName = 'node-a' AND ProcessName = 'node' AND MetricName IN (${metrics})`,
      ...(groupBy.length === 0 ? {} : { group_by: groupBy }),
    });
    return outcome(routing.compiler.compileStatement(view, query, context).resources.uses);
  };
  expect({
    memory_chart: read(['ProcRssBytes'], "'process.memory.usage'", ['_time_bucket']),
    open_files_chart: read(['ProcOpenFds'], "'process.open_file_descriptors'", ['_time_bucket']),
    window_peaks: read(
      ['ProcRssBytes', 'ProcThreads', 'ProcOpenFds'],
      "'process.memory.usage', 'process.threads', 'process.open_file_descriptors'",
      [],
    ),
  }).toEqual({
    memory_chart: 'read host_process_peaks_5m_86a1dc edges none',
    open_files_chart: 'read host_process_peaks_5m_86a1dc edges none',
    window_peaks: 'read host_process_peaks_5m_86a1dc edges none',
  });
});
