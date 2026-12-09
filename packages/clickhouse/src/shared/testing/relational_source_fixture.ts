import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { ClickHouseRollupShape } from '../db/rollup/rollup_shape.ts';

const SOURCE_START = Date.UTC(2026, 0, 1);

/** The installed rollup of `shape`, ready and covering three minutes from 2026-01-01. */
export function sourceRollup(shape: ClickHouseRollupShape): InstalledRollup {
  return {
    table: shape.target,
    name: shape.stable,
    hash: shape.hash,
    nullableColumns: new Set(),
    grainMs: shape.grainMs,
    dimensions: shape.dimensions,
    measures: new Set(shape.measures.keys()),
    from: null,
    ready: true,
    retired: false,
    retentionMs: null,
    covered: { fromMs: SOURCE_START, toMs: SOURCE_START + 180_000 },
    definition: shape.definition,
    owner: { declaration: '@frames/test.resources.json#rate', frame_id: 'test' },
  };
}
