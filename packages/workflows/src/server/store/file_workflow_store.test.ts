import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAreaLayers, type AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { hashFileContents, withHash } from '@noemata/cwd/file_system';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { workflowStateDirectory } from '../workflow_state_paths.ts';
import { FileWorkflowStore } from './file_workflow_store.ts';
import { workflowStoreValue } from './workflow_store.ts';

const REF = '@frames/rules.workflows.json#rule';
const FIRST = '2026-09-14T10:00:00.000Z';
const SECOND = '2026-09-14T10:05:00.000Z';
const STATE = { entries: { seed: { value: 42 } } };
let directory: string;
let lifetime: AbortController;
let wd: HostWorkingDirectory;
let coordinator: Coordinator;
let store: FileWorkflowStore;

const layersOver = (over: Coordinator): AreaFileLayer[] =>
  createAreaLayers({ coordinator: over, files: wd, areas: DEFAULT_FILE_STORE_AREAS });

beforeEach(async () => {
  lifetime = new AbortController();
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-store-'));
  wd = new HostWorkingDirectory({ cwd: directory });
  coordinator = temporaryLocalCoordinator();
  store = new FileWorkflowStore({ layers: layersOver(coordinator), signal: lifetime.signal });
});
afterEach(async () => {
  vi.restoreAllMocks();
  lifetime.abort();
  await fs.rm(directory, { recursive: true, force: true });
});

/** Replaces the stored position of {@link REF} with `text`. */
async function replacePosition(text: string): Promise<void> {
  const key = `${workflowStateDirectory(REF)}/schedule.json`;
  const current = (await coordinator.readValues([key], lifetime.signal)).get(key);
  const landed = await coordinator.compareAndSwap(
    [
      {
        key,
        expectedHash: current === undefined ? null : hashFileContents({ string: current }),
        value: text,
      },
    ],
    lifetime.signal,
  );
  expect(landed).toEqual(new Set([key]));
}

it('expires state and idle cursors according to the configured retention without reading expired payloads', async () => {
  store = new FileWorkflowStore({
    layers: layersOver(coordinator),
    signal: lifetime.signal,
    retention: { schedule_state_retention_days: 1 },
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const first = await admit();
  workflowStoreValue(
    (
      await store.commit([
        {
          position: first,
          signal: lifetime.signal,
          state: STATE,
          continuation: null,
          catchUpFrom: null,
        },
      ])
    )[0]!,
  );
  clock.mockReturnValue(now + 86400001);
  const current = await position();
  expect(current).toMatchObject({ lastAttempted: null, state: null });
  const bulk = vi.spyOn(wd, 'bulk');
  expect(await store.load([current])).toEqual([
    { success: { state: null, continuation: null, catchUpFrom: null } },
  ]);
  expect(bulk).not.toHaveBeenCalled();
  expect((await admit(SECOND)).lastAttempted).toBe(SECOND);
});

it('does not publish state if cancellation arrives while its payload is being written', async () => {
  const first = await admit();
  const operation = new AbortController();
  lifetime.signal.addEventListener('abort', () => operation.abort(), { once: true });
  const original = wd.bulk.bind(wd);
  vi.spyOn(wd, 'bulk').mockImplementation(async (writes, throwOnError, signal) => {
    const result = await original(writes, throwOnError, signal);
    if (writes.some((write) => 'write' in write && write.write.path.endsWith('.bin'))) {
      operation.abort();
    }
    return result;
  });
  const result = await store.commit([
    {
      position: first,
      signal: operation.signal,
      state: STATE,
      continuation: null,
      catchUpFrom: null,
    },
  ]);
  expect(result).toMatchObject([{ error: expect.any(Error) }]);
  expect(await position()).toEqual(first);
});

async function position() {
  return workflowStoreValue((await store.read([REF]))[0]!);
}
async function admit(occurrence = FIRST) {
  return workflowStoreValue(
    (await store.admit([{ position: await position(), occurrence, version: 1 }]))[0]!,
  );
}

it('consumes an occurrence even when its process never commits', async () => {
  const first = await admit();
  store = new FileWorkflowStore({ layers: layersOver(coordinator), signal: lifetime.signal });
  expect(await position()).toEqual(first);
  expect(await store.admit([{ position: first, occurrence: FIRST, version: 1 }])).toMatchObject([
    { error: expect.any(Error) },
  ]);
  expect((await admit(SECOND)).lastAttempted).toBe(SECOND);
});

it('admits exactly one concurrent claimant and refuses superseded publication', async () => {
  const initial = await position();
  const outcomes = (
    await Promise.all(
      [
        store,
        new FileWorkflowStore({ layers: layersOver(coordinator), signal: lifetime.signal }),
      ].map((instance) => instance.admit([{ position: initial, occurrence: FIRST, version: 1 }])),
    )
  ).flat();
  expect(outcomes.filter((result) => 'success' in result)).toHaveLength(1);
  const predecessor = await position();
  const successor = await admit(SECOND);
  expect(
    await store.commit([
      {
        position: predecessor,
        signal: lifetime.signal,
        state: STATE,
        continuation: null,
        catchUpFrom: null,
      },
    ]),
  ).toMatchObject([{ error: expect.any(Error) }]);
  expect(await position()).toEqual(successor);
  expect(await store.load([successor])).toEqual([
    { success: { state: null, continuation: null, catchUpFrom: null } },
  ]);
});

it('preserves committed state and intentional initialization progress across instances', async () => {
  const first = await admit();
  const saved = {
    state: STATE,
    catchUpFrom: null,
    continuation: {
      definitionHash: 'definition',
      completed: [
        { value: 'completed prefix' },
        {
          entries: { cursor: { value: 3 } },
          removed: ['noemata.alert'],
          value: { value: 'staged step' },
        },
      ],
      window: null,
      progress: { value: { processed_through: 123 } },
    },
  };
  const committed = workflowStoreValue(
    (await store.commit([{ position: first, signal: lifetime.signal, ...saved }]))[0]!,
  );
  const second = new FileWorkflowStore({
    layers: layersOver(coordinator),
    signal: lifetime.signal,
  });
  expect(await second.load([committed])).toEqual([{ success: saved }]);
  const next = await admit(SECOND);
  expect(await second.load([next])).toEqual([{ success: saved }]);
  const reset = workflowStoreValue(
    (
      await store.admit([{ position: next, occurrence: '2026-09-14T10:10:00.000Z', version: 2 }])
    )[0]!,
  );
  expect(await store.load([reset])).toEqual([
    { success: { state: null, continuation: null, catchUpFrom: null } },
  ]);
});

it('starts empty without consulting other workflow files', async () => {
  const root = workflowStateDirectory(REF);
  await wd.bulk(
    [
      {
        write: withHash({
          condition: { always: {} },
          path: `${root}/state.json`,
          contents: { string: 'not a current state payload' },
        }),
      },
      {
        write: withHash({
          condition: { always: {} },
          path: `${root}/runs/failed/meta.json`,
          contents: { string: 'deliberately unreadable historical record' },
        }),
      },
    ],
    true,
    lifetime.signal,
  );
  const bulk = vi.spyOn(wd, 'bulk');
  const initial = await position();
  expect(bulk).not.toHaveBeenCalled();
  expect(initial.lastAttempted).toBeNull();
  expect(await store.load([initial])).toEqual([
    { success: { state: null, continuation: null, catchUpFrom: null } },
  ]);
  const next = await admit('2026-09-14T10:10:00.000Z');
  expect(await store.load([next])).toEqual([
    { success: { state: null, continuation: null, catchUpFrom: null } },
  ]);
});

it('keeps current positions in the coordinator and out of the working directory', async () => {
  const testCoordinator = temporaryLocalCoordinator();
  const readValues = vi.spyOn(testCoordinator, 'readValues');
  const listValues = vi.spyOn(testCoordinator, 'listValues');
  store = new FileWorkflowStore({ layers: layersOver(testCoordinator), signal: lifetime.signal });
  const bulk = vi.spyOn(wd, 'bulk');
  const find = vi.spyOn(wd, 'find');
  expect((await position()).state).toBeNull();
  // Reads fetch records by path; listing enumerates current positions.
  expect(readValues.mock.calls.map(([keys]) => keys)).toEqual([
    [`${workflowStateDirectory(REF)}/schedule.json`],
  ]);
  expect(listValues).not.toHaveBeenCalled();
  expect(await store.list()).toEqual([]);
  expect(listValues.mock.calls.map(([prefix]) => prefix)).toEqual(['']);
  expect(bulk).not.toHaveBeenCalled();
  expect(find).not.toHaveBeenCalled();
});

it('rejects unsupported current-record formats without importing them', async () => {
  await replacePosition(JSON.stringify({ format: 1, ref: REF, last_occurrence: FIRST }));
  expect(await store.read([REF])).toMatchObject([{ error: expect.any(Error) }]);
});

it('batches warm current reads, admission, payload reads and publication independently', async () => {
  const refs = Array.from(
    { length: 32 },
    (_, index) => `@frames/rules.workflows.json#rule${index}`,
  );
  const fresh = (await store.read(refs)).map(workflowStoreValue);
  const first = (
    await store.admit(fresh.map((position) => ({ position, occurrence: FIRST, version: 1 })))
  ).map(workflowStoreValue);
  await store.commit(
    first.map((position) => ({
      position,
      signal: lifetime.signal,
      state: STATE,
      continuation: null,
      catchUpFrom: null,
    })),
  );
  const bulk = vi.spyOn(wd, 'bulk');
  const readValues = vi.spyOn(coordinator, 'readValues');
  const compareAndSwap = vi.spyOn(coordinator, 'compareAndSwap');
  const current = (await store.read(refs)).map(workflowStoreValue);
  const next = (
    await store.admit(current.map((position) => ({ position, occurrence: SECOND, version: 1 })))
  ).map(workflowStoreValue);
  await store.load(next);
  await store.commit(
    next.map((position) => ({
      position,
      signal: lifetime.signal,
      state: STATE,
      continuation: null,
      catchUpFrom: null,
    })),
  );
  expect(
    bulk.mock.calls.map(([operations]) => ({
      operation: Object.keys(operations[0]!)[0],
      count: operations.length,
    })),
  ).toEqual([
    { operation: 'read', count: 32 },
    { operation: 'write', count: 32 },
  ]);
  expect({
    reads: readValues.mock.calls.map(([keys]) => keys.length),
    swaps: compareAndSwap.mock.calls.map(([writes]) => writes.length),
  }).toEqual({ reads: [32], swaps: [32, 32] });
  const files = await wd.find({ patterns: ['**/*'] }, lifetime.signal);
  expect(files.items.some(({ entry }) => entry.path.includes('/runs/'))).toBe(false);
});

it('reads many positions with as many abort listeners as one position', async () => {
  const refs = Array.from(
    { length: 32 },
    (_, index) => `@frames/rules.workflows.json#rule${index}`,
  );
  await store.admit(
    (await store.read(refs))
      .map(workflowStoreValue)
      .map((position) => ({ position, occurrence: FIRST, version: 1 })),
  );
  const listen = vi.spyOn(lifetime.signal, 'addEventListener');
  const listenersFor = async (read: readonly string[]) => {
    listen.mockClear();
    expect((await store.read(read)).every((result) => 'success' in result)).toBe(true);
    return listen.mock.calls.length;
  };
  expect(await listenersFor(refs)).toBe(await listenersFor(refs.slice(0, 1)));
});

it('isolates corrupt current records and rejects listing them', async () => {
  await admit();
  await replacePosition('{');
  expect(await store.read([REF, '@frames/rules.workflows.json#other'])).toMatchObject([
    { error: expect.any(Error) },
    { success: { lastAttempted: null } },
  ]);
  await expect(store.list()).rejects.toThrow();
});

const OTHER = '@frames/rules.workflows.json#other';

/** Admits {@link REF} and {@link OTHER} at {@link FIRST}. */
async function admitBoth() {
  const fresh = (await store.read([REF, OTHER])).map(workflowStoreValue);
  return (
    await store.admit(fresh.map((position) => ({ position, occurrence: FIRST, version: 1 })))
  ).map(workflowStoreValue);
}

const byRef = (positions: readonly { workflowRef: string }[]) =>
  [...positions].sort((left, right) => left.workflowRef.localeCompare(right.workflowRef));

it('lists the version of a record that the listing read while another process replaces it', async () => {
  const [first, other] = await admitBoth();
  const runner = new FileWorkflowStore({
    layers: layersOver(coordinator),
    signal: lifetime.signal,
  });
  const listValues = coordinator.listValues.bind(coordinator);
  let replaced: unknown = null;
  vi.spyOn(coordinator, 'listValues').mockImplementation(async (prefix, signal) => {
    const values = await listValues(prefix, signal);
    // Another process admits the next occurrence after the listing read the record.
    replaced = workflowStoreValue(
      (await runner.admit([{ position: first!, occurrence: SECOND, version: 1 }]))[0]!,
    );
    return values;
  });
  const readValues = vi.spyOn(coordinator, 'readValues');

  expect(byRef(await store.list())).toEqual(byRef([first!, other!]));
  expect(readValues).not.toHaveBeenCalled();
  expect(await position()).toEqual(replaced);
});

it('lists every current record with one coordinator listing and no coordinator read', async () => {
  const positions = await admitBoth();
  const listValues = vi.spyOn(coordinator, 'listValues');
  const readValues = vi.spyOn(coordinator, 'readValues');

  expect(byRef(await store.list())).toEqual(byRef(positions));
  expect(listValues).toHaveBeenCalledTimes(1);
  expect(readValues).not.toHaveBeenCalled();
});

it('leaves out a record that the coordinator listing no longer holds', async () => {
  const [, other] = await admitBoth();
  const listValues = coordinator.listValues.bind(coordinator);
  vi.spyOn(coordinator, 'listValues').mockImplementation(async (prefix, signal) => {
    const values = await listValues(prefix, signal);
    values.delete(`${workflowStateDirectory(REF)}/schedule.json`);
    return values;
  });

  expect(await store.list()).toEqual([other]);
});

it('records a deletion on an existing position, lists it, and clears it on admission', async () => {
  const other = '@frames/rules.workflows.json#never_ran';
  await admit();
  expect(
    await store.markDeleted([
      { workflowRef: REF, revision: 'r2', title: 'Rule' },
      { workflowRef: other, revision: 'r2', title: 'Never ran' },
    ]),
  ).toEqual([{ success: true }, { success: false }]);
  expect((await position()).deleted).toEqual({ revision: 'r2', title: 'Rule' });
  expect(
    (await store.list()).map(({ workflowRef, deleted }) => ({ workflowRef, deleted })),
  ).toEqual([{ workflowRef: REF, deleted: { revision: 'r2', title: 'Rule' } }]);
  expect((await admit(SECOND)).deleted).toBeNull();
});

it('reads a position written without a deletion record', async () => {
  await admit();
  await replacePosition(
    JSON.stringify({
      format: 2,
      workflow_ref: REF,
      last_attempted: FIRST,
      updated_at_ms: 1,
      version: 1,
      state: null,
      continuing: false,
    }),
  );
  expect((await position()).deleted).toBeNull();
});

it('preserves a deletion recorded while an admitted run completes', async () => {
  const admitted = await admit();
  const publisher = new FileWorkflowStore({
    layers: layersOver(coordinator),
    signal: lifetime.signal,
  });
  await publisher.markDeleted([{ workflowRef: REF, revision: 'r2', title: 'Rule' }]);
  const committed = workflowStoreValue(
    (
      await store.commit([
        {
          position: admitted,
          signal: lifetime.signal,
          state: STATE,
          continuation: null,
          catchUpFrom: null,
        },
      ])
    )[0]!,
  );
  expect({ deleted: committed.deleted, saved: await store.load([committed]) }).toEqual({
    deleted: { revision: 'r2', title: 'Rule' },
    saved: [{ success: { state: STATE, continuation: null, catchUpFrom: null } }],
  });
});

it.each(['admission', 'state'] as const)(
  'rejects an obsolete state commit after a newer %s and deletion record',
  async (replacement) => {
    const admitted = await admit();
    if (replacement === 'admission') {
      await admit(SECOND);
    } else {
      workflowStoreValue(
        (
          await store.commit([
            {
              position: admitted,
              signal: lifetime.signal,
              state: { entries: { seed: { value: 99 } } },
              continuation: null,
              catchUpFrom: null,
            },
          ])
        )[0]!,
      );
    }
    await store.markDeleted([{ workflowRef: REF, revision: 'r2', title: 'Rule' }]);
    const before = await position();
    const result = await store.commit([
      {
        position: admitted,
        signal: lifetime.signal,
        state: STATE,
        continuation: null,
        catchUpFrom: null,
      },
    ]);
    expect(result).toMatchObject([{ error: expect.any(Error) }]);
    expect(await position()).toEqual(before);
  },
);

it('preserves a deletion marker replaced during the commit retry', async () => {
  const admitted = await admit();
  await store.markDeleted([{ workflowRef: REF, revision: 'r2', title: 'Rule' }]);
  const marked = await position();
  const publisher = new FileWorkflowStore({
    layers: layersOver(coordinator),
    signal: lifetime.signal,
  });
  const compareAndSwap = coordinator.compareAndSwap.bind(coordinator);
  let replaced = false;
  vi.spyOn(coordinator, 'compareAndSwap').mockImplementation(async (writes, signal) => {
    if (
      !replaced &&
      writes.some(
        ({ key, expectedHash }) =>
          key.endsWith('/schedule.json') && expectedHash === marked.revision,
      )
    ) {
      replaced = true;
      await publisher.markDeleted([{ workflowRef: REF, revision: 'r3', title: 'Latest rule' }]);
    }
    return compareAndSwap(writes, signal);
  });
  const committed = workflowStoreValue(
    (
      await store.commit([
        {
          position: admitted,
          signal: lifetime.signal,
          state: STATE,
          continuation: null,
          catchUpFrom: null,
        },
      ])
    )[0]!,
  );
  expect({ replaced, deleted: committed.deleted, saved: await store.load([committed]) }).toEqual({
    replaced: true,
    deleted: { revision: 'r3', title: 'Latest rule' },
    saved: [{ success: { state: STATE, continuation: null, catchUpFrom: null } }],
  });
});
