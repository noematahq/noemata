import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { ATOMIC_AREA_MAX_BYTES } from '../../shared/file_layer/coordinator_layer.ts';
import {
  AtomicAreaDeleteError,
  AtomicAreaFileTooLargeError,
  UnconditionalAtomicWriteError,
} from '../../shared/file_layer/coordinator_layer_errors.ts';
import type { FileMutationResult } from '../../shared/file_layer/file_layer.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import {
  DEFAULT_FILE_STORE_AREAS,
  WORKFLOW_SCHEDULE_STATE_AREA,
  WORKFLOW_STATE_AREA,
} from '../../shared/file_store/file_store_areas.ts';
import { StaleContentError } from '../../shared/file_system/file_errors.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import type { Condition } from '../../shared/file_system/file_operation.ts';
import type { FileTree } from '../../shared/file_tree/file_tree.ts';
import { LayeredWorkingDirectory } from '../../shared/layered/layered_working_directory.ts';
import { UnwritablePathError } from '../../shared/layered/layered_working_directory_errors.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

const lifetime = new AbortController();
let root: string;
let files: HostWorkingDirectory;
let coordinator: LocalCoordinator;
let wd: LayeredWorkingDirectory;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'area-layers-'));
  files = new HostWorkingDirectory({ cwd: path.join(root, 'workspace') });
  coordinator = new LocalCoordinator({ directory: path.join(root, 'coordination') });
  wd = new LayeredWorkingDirectory({
    layers: createAreaLayers({ coordinator, files, areas: DEFAULT_FILE_STORE_AREAS }),
    scope: {
      patterns: [WORKFLOW_SCHEDULE_STATE_AREA.pattern, WORKFLOW_STATE_AREA.pattern],
      exclude: [],
    },
    contents: null,
    onRefreshError: (error) => {
      throw error;
    },
    signal: lifetime.signal,
  });
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const POSITION = '.shared/workflows/checks/errors/schedule.json';
const STATE = '.shared/workflows/checks/errors/state-1.txt';

function write(filePath: string, text: string, condition: Condition) {
  return { write: withHash({ path: filePath, contents: { string: text }, condition }) };
}

function serializeTree(tree: FileTree): Record<string, string> {
  return Object.fromEntries(
    [...tree.entries.values()].map((entry) => [entry.path, `${entry.layer}:${entry.hash}`]),
  );
}

function errorName(result: FileMutationResult | undefined): string {
  return result !== undefined && 'error' in result ? result.error.name : 'success';
}

describe('area layers', () => {
  it('holds an atomic area as coordinator values and an eventual area as files of the storage', async () => {
    await wd.refresh(lifetime.signal);
    const position = write(POSITION, '{"n":1}', { ifAbsent: {} });
    const state = write(STATE, 'state', { always: {} });
    expect(await wd.mutate([position, state], lifetime.signal)).toEqual([
      { success: {} },
      { success: {} },
    ]);
    expect(serializeTree(wd.tree)).toEqual({
      [POSITION]: `workflow_schedule_state:${position.write.hash}`,
      [STATE]: `workflow_state:${state.write.hash}`,
    });
    expect(Object.fromEntries(await coordinator.listValues('', null))).toEqual({
      [POSITION]: '{"n":1}',
    });
    expect(
      (await files.find({ patterns: ['**/*'] }, signal)).items.map(({ entry }) => entry.path),
    ).toEqual([STATE]);
    const all = wd.select({ patterns: ['**/*'], exclude: [] });
    expect(
      (await all.read([POSITION, STATE], lifetime.signal)).map((file) =>
        'string' in file.contents ? file.contents.string : '<binary>',
      ),
    ).toEqual(['{"n":1}', 'state']);
  });

  it('replaces a coordinator value only by compare-and-swap on its hash', async () => {
    const first = write(POSITION, '{"n":1}', { ifAbsent: {} });
    await wd.mutate([first], lifetime.signal);
    const [lost] = await wd.mutate(
      [write(POSITION, '{"n":2}', { ifMatch: 'stale' })],
      lifetime.signal,
    );
    const [won] = await wd.mutate(
      [write(POSITION, '{"n":3}', { ifMatch: first.write.hash })],
      lifetime.signal,
    );
    expect(lost !== undefined && 'error' in lost && StaleContentError.is(lost.error)).toBe(true);
    expect(won).toEqual({ success: {} });
    const listValues = vi.spyOn(coordinator, 'listValues');
    expect(
      (await wd.contents.read([{ path: POSITION, hash: null }], lifetime.signal)).map(
        (file) => file.contents,
      ),
    ).toEqual([{ string: '{"n":3}' }]);
    expect(listValues).not.toHaveBeenCalled();
    expect(await coordinator.readValues([POSITION], null)).toEqual(
      new Map([[POSITION, '{"n":3}']]),
    );
    const [absent] = await wd.mutate(
      [write(POSITION, '{"n":4}', { ifAbsent: {} })],
      lifetime.signal,
    );
    expect(
      absent !== undefined &&
        'error' in absent &&
        StaleContentError.is(absent.error) && [absent.error.expectedHash, absent.error.actualHash],
    ).toEqual([null, withHash({ path: POSITION, contents: { string: '{"n":3}' } }).hash]);
  });

  it('rejects an unconditional, oversized, or deleting mutation of an atomic area before the coordinator', async () => {
    const results = await wd.mutate(
      [
        write(POSITION, '{}', { always: {} }),
        write(POSITION, 'x'.repeat(ATOMIC_AREA_MAX_BYTES + 1), { ifAbsent: {} }),
        { delete: { path: POSITION, condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(results.map(errorName)).toEqual([
      new UnconditionalAtomicWriteError('').name,
      new AtomicAreaFileTooLargeError('', 0, 0).name,
      new AtomicAreaDeleteError('').name,
    ]);
    expect(await coordinator.listValues('', null)).toEqual(new Map());
  });

  it('accepts no path outside the areas', async () => {
    const [outside] = await wd.mutate(
      [write('.shared/chat/room.md', 'hi', { always: {} })],
      lifetime.signal,
    );
    expect(errorName(outside)).toBe(new UnwritablePathError('').name);
    const [draft] = await wd.mutate([write('notes.md', 'hi', { always: {} })], lifetime.signal);
    expect(errorName(draft)).toBe(new UnwritablePathError('').name);
  });

  it('reads an unlisted file of an eventual area by path and hash', async () => {
    const data = write('.shared/workflows/checks/errors/data/ns/key/1-abc.txt', 'payload', {
      ifAbsent: {},
    });
    expect(await wd.mutate([data], lifetime.signal)).toEqual([{ success: {} }]);
    // The directory's scope leaves the data area out of its tree.
    expect(wd.tree.entries.has(data.write.path)).toBe(false);
    const [file] = await wd.contents.read(
      [{ path: data.write.path, hash: data.write.hash }],
      lifetime.signal,
    );
    expect(file?.contents).toEqual({ string: 'payload' });
  });
});
