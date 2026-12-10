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
import {
  assertWorkflowsStopped,
  discardInitializationProgress,
  initializingWorkflows,
} from './workflow_drain.ts';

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

const continuation = {
  definitionHash: 'old-hash',
  window: null,
  completed: [],
  progress: { value: 1 },
};
const state = { entries: { seed: { value: 42 } } };

/** Admits the next occurrence of `ref` and commits a yield with a continuation. */
async function yieldOnce(workflowRef: string) {
  const position = workflowStoreValue((await store.read([workflowRef]))[0]!);
  const occurrence = new Date().toISOString();
  const admitted = workflowStoreValue(
    (await store.admit([{ position, occurrence, version: 1 }]))[0]!,
  );
  const saved = workflowStoreValue(
    (
      await store.commit([
        { position: admitted, state, continuation, catchUpFrom: null, signal: lifetime.signal },
      ])
    )[0]!,
  );
  return { saved, occurrence };
}

const initializingRefs = async () =>
  (await initializingWorkflows(store)).map(({ position }) => position.workflowRef);

it('requires acknowledgement for a deployment whose files declare workflows', async () => {
  await expect(
    assertWorkflowsStopped({ files, store, confirmWorkflowsStopped: false }),
  ).rejects.toThrow('--confirm-workflows-stopped');
  await expect(
    assertWorkflowsStopped({ files: [], store, confirmWorkflowsStopped: false }),
  ).resolves.toBeUndefined();
  await expect(
    assertWorkflowsStopped({ files, store, confirmWorkflowsStopped: true }),
  ).resolves.toBeUndefined();
});

it('lists a continuation that waits for admission and one whose slice was admitted', async () => {
  const admittedRef = '@frames/b.workflows.json#check';
  await yieldOnce(ref);
  const { saved, occurrence } = await yieldOnce(admittedRef);
  const resumed = workflowStoreValue(
    (await store.admit([{ position: saved, occurrence, version: 1 }]))[0]!,
  );
  expect({ continuing: resumed.continuing, initializing: await initializingRefs() }).toEqual({
    continuing: false,
    initializing: [ref, admittedRef],
  });
});

it('discards initialization progress and keeps the workflow state', async () => {
  await yieldOnce(ref);
  await discardInitializationProgress(store, lifetime.signal);
  const position = workflowStoreValue((await store.read([ref]))[0]!);
  expect({
    initializing: await initializingRefs(),
    continuing: position.continuing,
    saved: await store.load([position]),
  }).toEqual({
    initializing: [],
    continuing: false,
    saved: [{ success: { state, continuation: null, catchUpFrom: null } }],
  });
});

it('does nothing for a deployment without initialization progress', async () => {
  await discardInitializationProgress(store, lifetime.signal);
  expect(await store.list()).toEqual([]);
});
