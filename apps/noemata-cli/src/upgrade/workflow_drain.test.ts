import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import { assertWorkflowsDrained } from './workflow_drain.ts';

let directory: string;
let lifetime: AbortController;
let store: FileWorkflowStore;
const ref = '@frames/a.workflows.json#check';
const files = [withHash({ path: '@frames/a.workflows.json', contents: { string: '{}' } })];
beforeEach(async () => {
  lifetime = new AbortController();
  directory = await fs.mkdtemp(join(tmpdir(), 'upgrade-drain-'));
  store = new FileWorkflowStore({
    signal: lifetime.signal,
    layers: createAreaLayers({
      coordinator: temporaryLocalCoordinator(),
      files: new HostWorkingDirectory({ cwd: directory }),
      areas: DEFAULT_FILE_STORE_AREAS,
    }),
  });
});
afterEach(async () => {
  lifetime.abort();
  await fs.rm(directory, { recursive: true, force: true });
});

it('requires acknowledgement once the plan is shown, for an unused workflow deployment', async () => {
  await expect(
    assertWorkflowsDrained({ files, store, confirmWorkflowsStopped: false, requireStopped: false }),
  ).resolves.toBeUndefined();
  await expect(
    assertWorkflowsDrained({ files, store, confirmWorkflowsStopped: false, requireStopped: true }),
  ).rejects.toThrow('--confirm-workflows-stopped');
  await expect(
    assertWorkflowsDrained({ files, store, confirmWorkflowsStopped: true, requireStopped: true }),
  ).resolves.toBeUndefined();
});

it('rejects continuations even after admission consumes the continuing flag, then preserves drained state', async () => {
  const position = workflowStoreValue((await store.read([ref]))[0]!);
  const occurrence = new Date().toISOString();
  const admitted = workflowStoreValue(
    (await store.admit([{ position, occurrence, version: 1 }]))[0]!,
  );
  const saved = workflowStoreValue(
    (
      await store.commit([
        {
          position: admitted,
          state: { entries: { seed: { value: 42 } } },
          continuation: {
            definitionHash: 'old-hash',
            window: null,
            completed: [],
            progress: { value: 1 },
          },
          catchUpFrom: null,
          signal: lifetime.signal,
        },
      ])
    )[0]!,
  );
  await expect(
    assertWorkflowsDrained({ files, store, confirmWorkflowsStopped: true, requireStopped: false }),
  ).rejects.toThrow('unfinished continuations');
  const resumed = workflowStoreValue(
    (await store.admit([{ position: saved, occurrence, version: 1 }]))[0]!,
  );
  expect(resumed.continuing).toBe(false);
  await expect(
    assertWorkflowsDrained({ files, store, confirmWorkflowsStopped: true, requireStopped: true }),
  ).rejects.toThrow('unfinished continuations');
  const drained = workflowStoreValue(
    (
      await store.commit([
        {
          position: resumed,
          state: { entries: { seed: { value: 42 } } },
          continuation: null,
          catchUpFrom: null,
          signal: lifetime.signal,
        },
      ])
    )[0]!,
  );
  await assertWorkflowsDrained({
    files,
    store,
    confirmWorkflowsStopped: true,
    requireStopped: true,
  });
  expect(await store.read([ref])).toEqual([{ success: drained }]);
  expect(await store.load([drained])).toEqual([
    {
      success: {
        state: { entries: { seed: { value: 42 } } },
        continuation: null,
        catchUpFrom: null,
      },
    },
  ]);
});
