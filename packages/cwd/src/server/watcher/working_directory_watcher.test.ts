import { mkdir, mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkingDirectoryWatcher } from './working_directory_watcher.ts';

/** Polls until `condition` holds or rejects after `timeoutMs`. */
function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = (): void => {
      if (condition()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`waitFor timed out after ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

describe('WorkingDirectoryWatcher', () => {
  let root: string;
  let watcher: WorkingDirectoryWatcher;
  let changes: string[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'wd-watcher-'));
    changes = [];
    watcher = new WorkingDirectoryWatcher(root);
    watcher.subscribe((batch) => changes.push(...batch));
    await watcher.start();
  });

  afterEach(async () => {
    await watcher.dispose();
    await rm(root, { recursive: true, force: true });
  });

  it('reports a created file as a forward-slashed workspace path', async () => {
    await mkdir(join(root, '@frames'), { recursive: true });
    await writeFile(join(root, '@frames', 'x.frame.json'), '{}');
    await waitFor(() => changes.includes('@frames/x.frame.json'));

    expect(changes).toContain('@frames/x.frame.json');
  });

  it('reports a deleted file', async () => {
    await writeFile(join(root, 'gone.md'), 'bye');
    await waitFor(() => changes.includes('gone.md'));
    const seen = changes.length;
    await unlink(join(root, 'gone.md'));
    await waitFor(() => changes.slice(seen).includes('gone.md'));

    expect(changes.slice(seen)).toContain('gone.md');
  });

  it('does not report machine-local state under .data/', async () => {
    await mkdir(join(root, '.data', 'clickhouse', 'data'), { recursive: true });
    await writeFile(join(root, '.data', 'clickhouse', 'data', 'part.bin'), 'rows');
    // Wait for a workspace change after the `.data/` write to confirm delivery.
    await writeFile(join(root, 'kept.md'), 'yes');
    await waitFor(() => changes.includes('kept.md'));

    expect(changes.some((path) => path.startsWith('.data'))).toBe(false);
  });

  it('stops delivering after unsubscribe', async () => {
    const seen: string[] = [];
    const unsubscribe = watcher.subscribe((batch) => seen.push(...batch));
    unsubscribe();

    await writeFile(join(root, 'after.md'), 'hi');
    // Wait for the active listener to receive the event before checking the unsubscribed listener.
    await waitFor(() => changes.includes('after.md'));

    expect(seen).toHaveLength(0);
  });
});
