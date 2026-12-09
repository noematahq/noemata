import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveFileStoreAreas } from '@noemata/cwd/file_store/areas';
import { createLocalAreaStorage } from './local_area_storage.ts';

/** Test-wide signal for coordinator operations. */
const signal = new AbortController().signal;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-workflow-state-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('keeps claims in SQLite under the project directory, scoped by the deployment name', async () => {
  const areas = resolveFileStoreAreas({});
  const storage = createLocalAreaStorage({
    projectDir: dir,
    areas,
    deployment: 'team',
  });

  const first = await storage.coordinator.claim('occurrence', 'a', { ttlMs: 60_000, signal });
  const second = await storage.coordinator.claim('occurrence', 'b', { ttlMs: 60_000, signal });

  expect({
    first: 'won' in first,
    second: 'won' in second,
    layers: storage.areaLayers.length,
    sqlite: existsSync(join(dir, '.data', 'coordination', 'team', '.locks', 'coordination.sqlite')),
  }).toEqual({ first: true, second: false, layers: areas.length, sqlite: true });
});
