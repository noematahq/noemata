import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { areaForPath, resolveFileStoreAreas } from '@noemata/cwd/file_store/areas';
import { pruneExpiredAreaFiles } from '@noemata/cwd/host/prune_expired_area_files';
import { workflowStateDirectory } from './workflow_state_paths.ts';

it('applies retention and indexing rules to every colocated state file without pruning definitions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-retention-'));
  const ref = '@frames/payments/checks.workflows.json#errors';
  const directory = workflowStateDirectory(ref);
  const files = [
    '@frames/payments/checks.workflows.json',
    `${directory}/runs/run-1/meta.json`,
    `${directory}/runs/run-1/state.json`,
    `${directory}/runs/run-1/steps/0000.arrow`,
    `${directory}/state.json`,
    `${directory}/schedule.json`,
  ];
  const areas = resolveFileStoreAreas();
  try {
    const at = new Date(Date.now() - 45 * 86_400_000);
    await Promise.all(
      files.map(async (file) => {
        const absolute = path.join(root, file);
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, 'state');
        await fs.utimes(absolute, at, at);
      }),
    );
    expect(files.map((file) => areaForPath(areas, file)?.indexed ?? true)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(await pruneExpiredAreaFiles({ root, areas })).toEqual({ deleted: 3 });
    const remains = await Promise.all(
      files.map(async (file) => {
        try {
          await fs.stat(path.join(root, file));
          return true;
        } catch {
          return false;
        }
      }),
    );
    expect(remains).toEqual([true, false, false, false, true, true]);
    const shortAreas = resolveFileStoreAreas({ schedule_state_retention_days: 40 });
    expect(await pruneExpiredAreaFiles({ root, areas: shortAreas })).toEqual({ deleted: 2 });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
