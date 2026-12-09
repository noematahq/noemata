import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { FileWorkflowStore } from './file_workflow_store.ts';

export async function createWorkflowTestStore(signal: AbortSignal): Promise<FileWorkflowStore> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-test-store-'));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  return new FileWorkflowStore({
    layers: createAreaLayers({
      coordinator: temporaryLocalCoordinator(),
      files: new HostWorkingDirectory({ cwd: directory }),
      areas: DEFAULT_FILE_STORE_AREAS,
    }),
    signal,
  });
}
