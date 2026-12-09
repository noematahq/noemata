import { expect, it } from 'vitest';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import {
  detectorRollups,
  PACK_OCCURRENCE_END,
  PACK_UNALIGNED_END,
  PackRouting,
} from '../../testing/pack_routing.ts';

/**
 * Declares, for each shipped burn rate detector whose SLI is a measure name,
 * a rollup of the detector's groups and SLI beside its workflows file, and
 * compiles the detector's burn rate statement with that rollup installed. Every
 * such detector must read its own rollup; the summary pins the variant and
 * edges, and the reason of each detector that reads raw rows.
 */
it(
  'routes each shipped burn rate detector to a rollup of its SLI',
  { timeout: 60_000 },
  async () => {
    const { files, detectors } = await detectorRollups('burn_rate');
    using routing = await PackRouting.create({ ...packFiles(), ...files });
    const summary: Record<string, string | { aligned: string; unaligned: string }> = {};
    const unrouted: string[] = [];
    for (const [key, { entry, declared, skipped }] of detectors) {
      const name = key.slice('@frames/'.length);
      if (declared === null) {
        summary[name] = `no rollup: ${skipped}`;
        continue;
      }
      const aligned = await routing.detector(entry, PACK_OCCURRENCE_END);
      summary[name] = { aligned, unaligned: await routing.detector(entry, PACK_UNALIGNED_END) };
      if (!aligned.startsWith(`read ${entry.name}_`)) {
        unrouted.push(name);
      }
    }
    expect({ refused: Object.fromEntries(routing.refused), unrouted }).toMatchSnapshot();
    expect(summary).toMatchSnapshot();
  },
);
