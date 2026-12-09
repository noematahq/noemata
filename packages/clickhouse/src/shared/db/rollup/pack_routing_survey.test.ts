import { expect, it } from 'vitest';
import {
  PACK_OCCURRENCE_END,
  PACK_UNALIGNED_END,
  PackRouting,
  packFilesWithRollups,
} from '../../testing/pack_routing.ts';

/**
 * Compiles the evaluation statement of every threshold, changes and burn rate
 * detector of every pack against the pack's own view, with every rollup
 * declaration of the packs installed, ready and covering the occurrence, at
 * an aligned and an unaligned occurrence end. The summary pins, per pack and
 * detector, the rollup each compile reads, or the refusal of the closest
 * rollup. Detectors of the other kinds are listed by kind.
 */
it('routes the shipped detectors to the shipped rollups by name', { timeout: 60_000 }, async () => {
  using routing = await PackRouting.create(packFilesWithRollups());
  const { entries } = await routing.store.listWorkflows(undefined, 'all');
  const summary: Record<string, Record<string, { aligned: string; unaligned: string }>> = {};
  for (const entry of entries.toSorted((a, b) => a.ref.localeCompare(b.ref))) {
    const aligned = await routing.detector(entry, PACK_OCCURRENCE_END);
    if (aligned === 'not a detection') {
      continue;
    }
    const pack = entry.path.split('/')[1]!;
    (summary[pack] ??= {})[`${entry.path.slice(`@frames/${pack}/`.length)}#${entry.name}`] = {
      aligned,
      unaligned: await routing.detector(entry, PACK_UNALIGNED_END),
    };
  }
  expect(summary).toMatchSnapshot();
});
