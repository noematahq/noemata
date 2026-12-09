import { afterEach, describe, expect, it } from 'vitest';
import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';
import { setStatementPolicy } from '@noemata/telemetry';
import {
  decodeResourceUses,
  encodeResourceUses,
  RESOURCE_USES_MAX_LENGTH,
} from './resource_uses_attribute.ts';

const USES: ResourceUse[] = [
  {
    rollup: {
      table: 'noemata_rollup_requests_1m',
      name: 'requests/1m',
      grainMs: 60_000,
      owner: { declaration: '@frames/a/acceleration.resources.json#requests', frame_id: 'a' },
      edges: 'both',
    },
  },
  { skipped_rollup: { name: 'requests/1h', code: 'grain', reason: '1h does not divide 5m' } },
  { stored_column: { table: 'otel_traces', column: '__nm_route', owner: null } },
];

afterEach(() => {
  setStatementPolicy();
});

describe('the noemata.db.resources attribute', () => {
  it('decodes the encoded uses, and omits an empty list, an oversized list, and the none capture mode', () => {
    const encoded = encodeResourceUses(USES);
    const oversized = encodeResourceUses([
      {
        skipped_rollup: {
          name: 'r',
          code: 'dimension',
          reason: 'x'.repeat(RESOURCE_USES_MAX_LENGTH),
        },
      },
    ]);
    const empty = encodeResourceUses([]);
    setStatementPolicy({ mode: 'none' });
    const uncaptured = encodeResourceUses(USES);
    expect({
      decoded: decodeResourceUses(encoded),
      oversized,
      empty,
      uncaptured,
    }).toEqual({ decoded: USES, oversized: null, empty: null, uncaptured: null });
  });

  it('decodes nothing from a value that is not the JSON of a list', () => {
    expect([undefined, 3, '{"rollup":{}}', 'not json'].map(decodeResourceUses)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
