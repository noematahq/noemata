import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeScreenshot } from './write_screenshot.ts';

const IMAGE = Buffer.from('not really a png', 'utf8');
// 2026-07-25T14:12:33Z
const CAPTURED_AT = new Date(Date.UTC(2026, 6, 25, 14, 12, 33));

async function withProject(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'screenshot-'));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('writeScreenshot', () => {
  it('writes a timestamped file under the project by default', async () => {
    await withProject(async (dir) => {
      const reported = await writeScreenshot({
        image: IMAGE,
        routeId: 'services/checkout',
        projectDir: dir,
        cwd: dir,
        out: undefined,
        capturedAt: CAPTURED_AT,
      });

      expect(reported).toBe('.data/screenshots/services-checkout-20260725T141233.png');
      expect(await fs.readFile(path.join(dir, reported))).toEqual(IMAGE);
    });
  });

  it('honours --out, resolved against the cwd', async () => {
    await withProject(async (dir) => {
      const reported = await writeScreenshot({
        image: IMAGE,
        routeId: 'services/checkout',
        projectDir: dir,
        cwd: dir,
        out: 'shots/latest.png',
        capturedAt: CAPTURED_AT,
      });

      expect(reported).toBe('shots/latest.png');
      expect(await fs.readFile(path.join(dir, 'shots/latest.png'))).toEqual(IMAGE);
    });
  });

  it('reports an absolute path when the file is not under the cwd', async () => {
    await withProject(async (dir) => {
      await withProject(async (elsewhere) => {
        const reported = await writeScreenshot({
          image: IMAGE,
          routeId: 'services/checkout',
          projectDir: dir,
          // A sibling of the project, so the project is not below it.
          cwd: elsewhere,
          out: undefined,
          capturedAt: CAPTURED_AT,
        });

        // Printed to be opened as-is: a `../…` path out of the cwd would be
        // noise, and a project-relative one would name a file that isn't there.
        expect(path.isAbsolute(reported)).toBe(true);
        expect(await fs.readFile(reported)).toEqual(IMAGE);
      });
    });
  });

  it('flattens a route that would otherwise nest directories', async () => {
    await withProject(async (dir) => {
      const reported = await writeScreenshot({
        image: IMAGE,
        routeId: '@clickhouse/views/queries',
        projectDir: dir,
        cwd: dir,
        out: undefined,
        capturedAt: CAPTURED_AT,
      });

      expect(reported).toBe('.data/screenshots/clickhouse-views-queries-20260725T141233.png');
    });
  });
});
