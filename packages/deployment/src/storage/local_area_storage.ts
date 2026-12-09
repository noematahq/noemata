import { join } from 'node:path';
import { createAreaLayers, type AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { pruneExpiredAreaFiles } from '@noemata/cwd/host/prune_expired_area_files';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import {
  DEFAULT_LOCAL_COORDINATION_PATH,
  localCoordinationDirectory,
} from '../client/local_coordination_directory.ts';

/** Storage for operational file areas and coordination. */
export interface AreaStorage {
  /** Holds persistent atomic records, claims, and leases. */
  coordinator: Coordinator;
  /** The layers serving the requested operational file areas. */
  areaLayers: readonly AreaFileLayer[];
  /** Periodic work the storage cannot do by itself, or `null`. */
  housekeeping: ((signal: AbortSignal) => Promise<void>) | null;
}

/**
 * Builds machine-local operational storage independently of the deployment file backend.
 * Eventual-area files stay in the project directory. Claims and leases use SQLite
 * under `.data/coordination/<deployment>`.
 */
export function createLocalAreaStorage(options: {
  projectDir: string;
  areas: readonly FileStoreArea[];
  deployment: string;
}): AreaStorage {
  const { projectDir, areas, deployment } = options;
  const coordinator = new LocalCoordinator({
    directory: localCoordinationDirectory(
      join(projectDir, DEFAULT_LOCAL_COORDINATION_PATH),
      deployment,
    ),
  });
  return {
    coordinator,
    areaLayers: createAreaLayers({
      coordinator,
      files: new HostWorkingDirectory({ cwd: projectDir }),
      areas,
    }),
    housekeeping: async () => {
      await pruneExpiredAreaFiles({ root: projectDir, areas });
    },
  };
}
