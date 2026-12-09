import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pruneExpiredAreaFiles } from './prune_expired_area_files.ts';

const AREA = {
  id: 'runs',
  pattern: '.shared/workflows/runs/**',
  retention: { expire_after: { days: 30 } },
  indexed: false,
  consistency: 'eventual',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

describe('pruneExpiredAreaFiles', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'prune-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function writeAged(relPath: string, ageDays: number): Promise<void> {
    const fullPath = path.join(root, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, 'x', 'utf-8');
    const at = new Date(Date.now() - ageDays * DAY_MS);
    await fs.utimes(fullPath, at, at);
  }

  it('deletes only expired files under the area, collapsing emptied dirs', async () => {
    await writeAged('.shared/workflows/runs/old/meta.json', 45);
    await writeAged('.shared/workflows/runs/old/steps/0000.json', 45);
    await writeAged('.shared/workflows/runs/fresh/meta.json', 1);
    await writeAged('elsewhere/old.json', 45);

    const { deleted } = await pruneExpiredAreaFiles({ root, areas: [AREA] });

    expect(deleted).toBe(2);
    await expect(fs.stat(path.join(root, '.shared/workflows/runs/old'))).rejects.toThrow();
    await expect(
      fs.stat(path.join(root, '.shared/workflows/runs/fresh/meta.json')),
    ).resolves.toBeTruthy();
    await expect(fs.stat(path.join(root, 'elsewhere/old.json'))).resolves.toBeTruthy();
  });

  it('is a no-op for a missing prefix and forever areas', async () => {
    await writeAged('kept.json', 100);
    const { deleted } = await pruneExpiredAreaFiles({
      root,
      areas: [
        AREA,
        {
          id: 'kept',
          pattern: 'kept',
          retention: { forever: {} },
          indexed: true,
          consistency: 'eventual',
        },
      ],
    });
    expect(deleted).toBe(0);
    await expect(fs.stat(path.join(root, 'kept.json'))).resolves.toBeTruthy();
  });

  it('prunes nested matches while preserving files claimed by an earlier area', async () => {
    const protectedArea = {
      id: 'protected_runs',
      pattern: '**/runs/*/keep.json',
      retention: { forever: {} },
      indexed: false,
      consistency: 'eventual',
    } as const;
    const nestedArea = {
      id: 'nested_runs',
      pattern: '**/.shared/workflows/*/*/runs/**',
      retention: { expire_after: { days: 30 } },
      indexed: false,
      consistency: 'eventual',
    } as const;
    const stateArea = {
      id: 'state',
      pattern: '**/.shared/workflows/*/*/state.json',
      retention: { expire_after: { days: 10 } },
      indexed: false,
      consistency: 'eventual',
    } as const;
    const base = '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/run-1';
    await writeAged(`${base}/meta.json`, 45);
    await writeAged(`${base}/keep.json`, 45);
    await writeAged(`${base}/fresh.json`, 1);
    await writeAged(
      '@frames/team/service.frame.json/.shared/workflows/check/errors/state.json',
      20,
    );
    await fs.mkdir(path.join(root, 'unrelated/empty'), { recursive: true });

    const { deleted } = await pruneExpiredAreaFiles({
      root,
      areas: [protectedArea, nestedArea, stateArea],
    });

    expect(deleted).toBe(2);
    await expect(fs.stat(path.join(root, `${base}/meta.json`))).rejects.toThrow();
    await expect(fs.stat(path.join(root, `${base}/keep.json`))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(root, `${base}/fresh.json`))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(root, 'unrelated/empty'))).resolves.toBeTruthy();
  });
});
