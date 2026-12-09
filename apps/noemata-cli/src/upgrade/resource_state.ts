import type { FileLayer } from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import {
  DEFAULT_FILE_STORE_AREAS,
  RESOURCE_LEDGER_AREA,
  areaScope,
} from '@noemata/cwd/file_store/areas';
import { UpgradeError } from './upgrade_errors.ts';
import { upgradeResourceLedger } from './migrations/0005_frame_vocabulary/resource_ledger.ts';

/** A read-only preview and an idempotent write performed under the resource installation lock. */
export interface ResourceStateUpgrade {
  previewLayers: readonly FileLayer[];
  apply(signal: AbortSignal): Promise<void>;
}

/** Stages resource-ledger conversion without exposing old formats to the current installer. */
export async function stageResourceState(
  layers: readonly FileLayer[],
  signal: AbortSignal,
): Promise<ResourceStateUpgrade> {
  const scope = areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA);
  const directory = new LayeredWorkingDirectory({
    layers,
    scope,
    contents: null,
    onRefreshError: () => {},
    signal,
  });
  const { next } = await directory.refresh(signal);
  const before = await directory.contents.read([...next.entries.values()], signal);
  const after = before.map(upgradeResourceLedger);
  return {
    previewLayers: [new MemoryLayer({ id: 'upgrade-resource-ledger', files: after, scope })],
    async apply(signal) {
      const { next: current } = await directory.refresh(signal);
      if (
        current.entries.size !== before.length ||
        before.some((file, index) => {
          const hash = current.entries.get(file.path)?.hash;
          return hash !== file.hash && hash !== after[index]!.hash;
        })
      ) {
        throw new UpgradeError(
          'Resource state changed while planning the upgrade. Keep resource writers stopped and retry.',
        );
      }
      const mutations = after.flatMap((file, index) =>
        file.hash === current.entries.get(file.path)?.hash
          ? []
          : [{ write: { ...file, condition: { ifMatch: before[index]!.hash } } }],
      );
      const results = await directory.mutate(mutations, signal);
      const errors = results.flatMap((result) => ('error' in result ? [result.error] : []));
      if (errors.length > 0) {
        throw new AggregateError(
          errors,
          'Resource ledger upgrade failed. Keep old instances stopped and retry.',
        );
      }
    },
  };
}
