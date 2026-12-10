import { expect, it } from 'vitest';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import {
  PACK_OCCURRENCE_END,
  PACK_UNALIGNED_END,
  PackRouting,
  outcome,
  packFilesWithRollups,
} from '../../testing/pack_routing.ts';

const TEMPLATES = '@frames/@opentelemetry/services/{ServiceName}/backend.templates.json';
const HOST = '@frames/@opentelemetry/views/traces/acceleration.resources.json';

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

/** The grouping-sets statement of the service overview, scoped to one service as the service route scopes it. */
function overviewStatement(): Query {
  const file = JSON.parse(packFiles()[TEMPLATES] as string) as {
    templates: {
      blocks: Record<
        string,
        { reference: { '@block/context': { extend: Record<string, { '@expr/query': Query }> } } }
      >;
    };
  };
  const query = file.templates.blocks.backend_overview!.reference['@block/context'].extend
    .svc_entry_sets!['@expr/query'] as Query & { resolution?: unknown };
  const { resolution: _resolution, ...statement } = query;
  return { ...statement, where: "ServiceName = 'checkout'" } as Query;
}

it('reads every grouping set of the service overview from the entry_requests rollup', async () => {
  using routing = await PackRouting.create(packFilesWithRollups());
  const host = await routing.host(HOST);
  if (host instanceof Error) {
    throw host;
  }
  const read = (end: number) =>
    outcome(
      routing.compiler.compileStatement(host, structuredQueryToNode(overviewStatement()), {
        timerange: { start: end - 4 * 3_600_000, end },
        resolution: { interval: { value: 5, unit: 'minutes' } },
        interval: { value: 5, unit: 'minutes' },
      }).resources.uses,
    );
  expect({ aligned: read(PACK_OCCURRENCE_END), unaligned: read(PACK_UNALIGNED_END) }).toEqual({
    aligned: expect.stringMatching(/^read entry_requests_5m_\w+ edges none$/),
    unaligned: expect.stringMatching(/^read entry_requests_5m_\w+ edges both$/),
  });
});
