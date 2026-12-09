import { mkdir, mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { waitFor } from '@noemata/std/wait_for.ts';
import { MAX_EXCLUDED_DIRECTORIES, Watcher, type WatchEvent } from './watcher.ts';
import { WatcherExclusionLimitError } from './watcher_errors.ts';

describe('Watcher', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'watcher-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reports a created file with a forward-slashed relative path', async () => {
    const events: WatchEvent[] = [];
    const watcher = new Watcher(
      root,
      (batch) => {
        events.push(...batch);
      },
      { debounceMs: 50 },
    );
    await watcher.start();

    await mkdir(join(root, 'nested'), { recursive: true });
    await writeFile(join(root, 'nested', 'hello.md'), 'world');
    await waitFor(() => events.some((e) => e.relativePath === 'nested/hello.md'));
    await watcher.close();

    const created = events.find((e) => e.relativePath === 'nested/hello.md');
    expect(created?.type).toBe('create');
  });

  it('reports a deleted file', async () => {
    await writeFile(join(root, 'gone.md'), 'bye');
    const events: WatchEvent[] = [];
    const watcher = new Watcher(
      root,
      (batch) => {
        events.push(...batch);
      },
      { debounceMs: 50 },
    );
    await watcher.start();

    await unlink(join(root, 'gone.md'));
    await waitFor(() => events.some((e) => e.relativePath === 'gone.md' && e.type === 'delete'));
    await watcher.close();

    expect(events.some((e) => e.relativePath === 'gone.md' && e.type === 'delete')).toBe(true);
  });

  it('coalesces rapid writes to one file into a single batch entry', async () => {
    const batches: WatchEvent[][] = [];
    const watcher = new Watcher(
      root,
      (batch) => {
        batches.push(batch);
      },
      { debounceMs: 200 },
    );
    await watcher.start();

    // All three writes finish inside the debounce window and coalesce to one entry.
    await writeFile(join(root, 'churn.md'), 'v1');
    await writeFile(join(root, 'churn.md'), 'v2');
    await writeFile(join(root, 'churn.md'), 'v3');
    await waitFor(() => batches.flat().some((e) => e.relativePath === 'churn.md'));
    await watcher.close();

    const churn = batches.flat().filter((e) => e.relativePath === 'churn.md');
    expect(churn.length).toBe(1);
  });

  it('does not emit events for ignored directories', async () => {
    const events: WatchEvent[] = [];
    const watcher = new Watcher(
      root,
      (batch) => {
        events.push(...batch);
      },
      {
        debounceMs: 50,
        ignore: ['**/skip'],
      },
    );
    await watcher.start();

    await mkdir(join(root, 'node_modules'), { recursive: true });
    await writeFile(join(root, 'node_modules', 'pkg.json'), '{}');
    await mkdir(join(root, 'skip'), { recursive: true });
    await writeFile(join(root, 'skip', 'ignored.md'), 'no');
    // Observe a later write to confirm the batch containing the ignored paths was delivered.
    await writeFile(join(root, 'kept.md'), 'yes');
    await waitFor(() => events.some((e) => e.relativePath === 'kept.md'));
    await watcher.close();

    expect(events.some((e) => e.relativePath === 'kept.md')).toBe(true);
    expect(events.some((e) => e.relativePath.startsWith('node_modules'))).toBe(false);
    expect(events.some((e) => e.relativePath.startsWith('skip'))).toBe(false);
  });

  it('does not emit events for excluded directories', async () => {
    const events: WatchEvent[] = [];
    const watcher = new Watcher(
      root,
      (batch) => {
        events.push(...batch);
      },
      { debounceMs: 50, exclude: ['excluded'] },
    );
    await watcher.start();

    await mkdir(join(root, 'excluded', 'nested'), { recursive: true });
    await writeFile(join(root, 'excluded', 'nested', 'hidden.md'), 'no');
    await mkdir(join(root, 'kept', 'excluded'), { recursive: true });
    await writeFile(join(root, 'kept', 'excluded', 'shown.md'), 'yes');
    await waitFor(() => events.some((e) => e.relativePath === 'kept/excluded/shown.md'));
    await watcher.close();

    // The root-level directory is excluded, while a nested directory with the same name is reported.
    expect(events.some((e) => e.relativePath.startsWith('excluded'))).toBe(false);
  });

  it('rejects more excluded directories than FSEvents accepts', () => {
    // The root's `node_modules` and `.git` use two exclusion slots.
    const exclude = Array.from({ length: MAX_EXCLUDED_DIRECTORIES - 1 }, (_, i) => `dir-${i}`);

    expect(() => new Watcher(root, () => {}, { exclude: exclude.slice(1) })).not.toThrow();
    expect(() => new Watcher(root, () => {}, { exclude })).toThrow(WatcherExclusionLimitError);
  });
});
