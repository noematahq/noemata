import { describe, expect, it } from 'vitest';
import { queryResources } from './query_resources.ts';
import { resourcePageHref } from './usage_page_href.ts';

const FILE = '@frames/@opentelemetry/views/traces/acceleration.resources.json';

describe('queryResources', () => {
  it('lists reads before skips, with grain, raw edges and declaration links', () => {
    expect(
      queryResources([
        { skipped_rollup: { name: 'requests/1h', code: 'grain', reason: '1h does not divide 5m' } },
        {
          rollup: {
            table: 'noemata_rollup_requests_5m',
            name: 'requests/5m',
            grainMs: 300_000,
            owner: { declaration: `${FILE}#requests`, frame_id: '@opentelemetry/views/traces' },
            edges: 'start',
          },
        },
        { stored_column: { table: 'otel_traces', column: '__nm_route', owner: null } },
      ]),
    ).toEqual({
      reads: [
        {
          kind: 'rollup',
          name: 'requests/5m',
          table: 'noemata_rollup_requests_5m',
          detail: '5m grain, raw rows at the window start',
          declaration: `${FILE}#requests`,
          href: resourcePageHref('@opentelemetry/views/traces', `${FILE}#requests`),
        },
        {
          kind: 'stored_column',
          name: '__nm_route',
          table: 'otel_traces',
          detail: null,
          declaration: null,
          href: null,
        },
      ],
      skipped: [{ name: 'requests/1h', code: 'grain', reason: '1h does not divide 5m' }],
    });
  });
});
