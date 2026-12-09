import { useCallback, useMemo } from 'react';
import {
  installedPackOf,
  isPackManifestPath,
  packDirOf,
  type InstalledPack,
  parsePackManifest,
  type PackManifest,
} from '@noemata/frames-store/pack_manifest.ts';
import { PackManifestInvalidError } from '@noemata/frames-store/pack_manifest_errors.ts';
import type { DraftPathDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { useClient } from '../../client/use_client.ts';
import { useLoaded } from '../../hooks/use_loaded.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { readFileVersions } from './read_file_versions.ts';

/** The published and draft versions of a pack whose manifest the draft changes. */
export interface PackVersionChange {
  /**
   * The pack as the published manifest describes it, or `null` when no valid
   * manifest is published. It identifies the pack's files while the draft
   * deletes the manifest.
   */
  served: InstalledPack | null;
  /** The version in the draft's manifest, or `null` when the draft has no valid manifest. */
  draft: string | null;
}

/** Version changes by pack directory, e.g. `@frames/@opentelemetry`. */
export type PackVersionChanges = ReadonlyMap<string, PackVersionChange>;

const NO_CHANGES: PackVersionChanges = new Map();

/**
 * Reads the published and draft versions for changed pack manifests in
 * `paths`. Returns an empty map before the first successful read and after a
 * read fails.
 */
export function usePackVersionChanges(paths: readonly DraftPathDTO[]): PackVersionChanges {
  const client = useClient();
  const { workingDirectory } = useWorkspaceContext();
  // The manifests' hashes identify the read, so other changes to the draft don't repeat it.
  const key = JSON.stringify(
    paths
      .filter(({ path }) => isPackManifestPath(path))
      .map(({ path, draft, revision }) => [path, draft, revision]),
  );
  const manifests = useMemo(
    () =>
      (JSON.parse(key) as [string, string | null, string | null][]).map(
        ([path, draft, revision]) => ({ path, draft, revision }),
      ),
    [key],
  );
  const load = useCallback(
    async (signal: AbortSignal): Promise<PackVersionChanges> =>
      manifests.length === 0
        ? NO_CHANGES
        : new Map(
            (await readFileVersions(client, workingDirectory, manifests, signal)).map(
              ({ path, published, draft }) => {
                const served = manifestOf(published, path);
                return [
                  packDirOf(path).slice(0, -1),
                  {
                    served:
                      served === null
                        ? null
                        : installedPackOf(
                            path,
                            served,
                            served.files.map((file) => file.path),
                          ),
                    draft: manifestOf(draft, path)?.version ?? null,
                  },
                ];
              },
            ),
          ),
    [client, workingDirectory, manifests],
  );
  const loaded = useLoaded(load);
  return 'loaded' in loaded ? loaded.loaded : NO_CHANGES;
}

/** The parsed manifest, or `null` when there is no file or it is invalid. Validation reports an invalid manifest. */
function manifestOf(text: string | null, path: string): PackManifest | null {
  if (text === null) {
    return null;
  }
  try {
    return parsePackManifest(text, path);
  } catch (error) {
    if (PackManifestInvalidError.is(error)) {
      return null;
    }
    throw error;
  }
}
