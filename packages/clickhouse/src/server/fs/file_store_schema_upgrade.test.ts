import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { WorkingDirectory } from '@noemata/cwd/working_directory';
import { isAbortError } from '@noemata/std/abort.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import type { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import {
  FILE_STORE_SCHEMA_MARKER_PATH,
  readFileStoreSchemaStatus,
  upgradeFileStoreSchema,
  type FileStoreSchemaTarget,
  type UpgradeFileStoreSchemaOptions,
} from './file_store_schema_upgrade.ts';

const V1: FileStoreSchemaTarget = { version: 1, fingerprint: 'aaaa' };

let dir: string;
let wd: HostWorkingDirectory;
let coordinator: LocalCoordinator;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'schema-upgrade-'));
  wd = new HostWorkingDirectory({ cwd: dir });
  coordinator = temporaryLocalCoordinator();
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

/** An instance: counts its DDL applications and records the outcome. */
function instance(holder: string, target: FileStoreSchemaTarget, gate?: Promise<void>) {
  const applied: string[] = [];
  const run = (overrides: Partial<UpgradeFileStoreSchemaOptions> = {}) =>
    upgradeFileStoreSchema({
      wd,
      target,
      apply: async () => {
        await gate;
        applied.push(holder);
      },
      coordinator,
      holder,
      logger: SILENT_LOGGER,
      signal: new AbortController().signal,
      waitMs: 5,
      ...overrides,
    });
  return { applied, run };
}

async function readMarker(): Promise<unknown> {
  return JSON.parse(await fs.readFile(path.join(dir, FILE_STORE_SCHEMA_MARKER_PATH), 'utf-8'));
}

describe('upgradeFileStoreSchema', () => {
  it('applies on a fresh deployment, records the marker, and is a no-op after', async () => {
    const first = instance('node-a', V1);
    expect(await first.run()).toEqual({ applied: {} });
    expect(first.applied).toEqual(['node-a']);
    expect(await readMarker()).toEqual({
      format: 1,
      version: 1,
      fingerprint: 'aaaa',
      applied_at: expect.any(String),
      applied_by: 'node-a',
    });

    const second = instance('node-b', V1);
    expect(await second.run()).toEqual({ current: {} });
    expect(second.applied).toEqual([]);
    // The claim was handed back: nothing lingers for the next target.
    expect(await coordinator.read(['schema-upgrade:1:aaaa'], null)).toEqual(new Map());
  });

  it('lets exactly one of several booting instances apply; the rest wait for its marker', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nodes = ['a', 'b', 'c'].map((name) => instance(`node-${name}`, V1, gate));
    const outcomes = nodes.map((node) => node.run());
    // Everyone is past the claim before the winner's DDL completes.
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    release();
    const results = await Promise.all(outcomes);

    const appliedBy = nodes.flatMap((node) => node.applied);
    expect(appliedBy).toHaveLength(1);
    expect(results.filter((outcome) => 'applied' in outcome)).toHaveLength(1);
    expect(results.filter((outcome) => 'current' in outcome)).toHaveLength(2);
    expect((await readMarker()) as { applied_by: string }).toMatchObject({
      applied_by: appliedBy[0],
    });
  });

  it('re-applies on a version bump or an area-policy change, never on a downgrade', async () => {
    await instance('node-a', V1).run();

    // Same version, different area policy (a retention change): re-applied.
    const retuned = instance('node-b', { version: 1, fingerprint: 'bbbb' });
    expect(await retuned.run()).toEqual({ applied: {} });
    expect(retuned.applied).toEqual(['node-b']);

    // A newer binary: re-applied, and the marker moves up.
    const newer = instance('node-c', { version: 2, fingerprint: 'bbbb' });
    expect(await newer.run()).toEqual({ applied: {} });
    expect((await readMarker()) as { version: number }).toMatchObject({ version: 2 });

    // An older binary booting against it: nothing applied, and told so.
    const older = instance('node-d', { version: 1, fingerprint: 'bbbb' });
    expect(await older.run()).toEqual({ outdated: { applied: 2 } });
    expect(older.applied).toEqual([]);
  });

  it('treats a marker it cannot read as absent and replaces it', async () => {
    const markerPath = path.join(dir, FILE_STORE_SCHEMA_MARKER_PATH);
    await fs.mkdir(path.dirname(markerPath), { recursive: true });
    for (const content of ['{ torn', 'null', '[1]', '{"format":"1"}']) {
      await fs.writeFile(markerPath, content);
      const node = instance('node-a', V1);
      expect(await node.run()).toEqual({ applied: {} });
      expect((await readMarker()) as { version: number }).toMatchObject({ version: 1 });
    }
  });

  it('stands down before a marker written at a newer format', async () => {
    // Only a newer binary writes a format it does not know; re-applying this
    // binary's DDL over it would downgrade the deployment.
    const markerPath = path.join(dir, FILE_STORE_SCHEMA_MARKER_PATH);
    await fs.mkdir(path.dirname(markerPath), { recursive: true });
    await fs.writeFile(markerPath, JSON.stringify({ format: 2, version: 3, fingerprint: 'zz' }));
    const node = instance('node-a', V1);
    expect(await node.run()).toEqual({ outdated: { applied: 2 } });
    expect(node.applied).toEqual([]);
    expect(JSON.parse(await fs.readFile(markerPath, 'utf-8'))).toMatchObject({ format: 2 });
  });

  it('hands the claim back even when the lifetime ended during apply', async () => {
    const controller = new AbortController();
    const node = instance('node-a', V1);
    const pending = node.run({
      signal: controller.signal,
      // Shutdown lands mid-DDL, and the DDL then fails with it.
      apply: async () => {
        controller.abort();
        throw new Error('DDL failed: connection closed');
      },
    });
    // The DDL's own error is what surfaces, and the claim is free again.
    await expect(pending).rejects.toThrow('DDL failed');
    expect(await coordinator.read(['schema-upgrade:1:aaaa'], null)).toEqual(new Map());
  });

  it('stops waiting when the caller ends', async () => {
    // Hold the claim so the instance under test must wait.
    await coordinator.claim('schema-upgrade:1:aaaa', 'someone-else', {
      ttlMs: 60_000,
      signal: null,
    });
    const controller = new AbortController();
    const node = instance('node-a', V1);
    const pending = node.run({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toSatisfy(isAbortError);
    expect(node.applied).toEqual([]);
  });

  it('applies on a store without tables, whose reads report it uninitialized', async () => {
    const store = uninitializedUntilApplied();
    const node = instance('node-a', V1);
    expect(await node.run({ wd: store.wd, apply: store.apply(node.applied) })).toEqual({
      applied: {},
    });
    expect(node.applied).toEqual(['node-a']);
    expect(await readMarker()).toMatchObject({ version: 1, fingerprint: 'aaaa' });
  });
});

describe('readFileStoreSchemaStatus', () => {
  it('reports a store without tables as missing, without applying anything', async () => {
    const store = uninitializedUntilApplied();
    const signal = new AbortController().signal;
    expect(await readFileStoreSchemaStatus(store.wd, V1, signal)).toEqual({ missing: {} });
    expect(await readFileStoreSchemaStatus(wd, V1, signal)).toEqual({ missing: {} });
  });
});

/**
 * A store whose reads throw `FileStoreNotInitializedError` until `apply` runs,
 * the way the ClickHouse client reports a database without tables.
 */
function uninitializedUntilApplied(): {
  wd: WorkingDirectory;
  apply: (applied: string[]) => () => Promise<void>;
} {
  let initialized = false;
  const store: WorkingDirectory = Object.assign(Object.create(wd), {
    read: (...args: Parameters<WorkingDirectory['read']>) => {
      if (!initialized) {
        return Promise.reject(new FileStoreNotInitializedError('noemata_test'));
      }
      return wd.read(...args);
    },
  });
  return {
    wd: store,
    apply: (applied) => async () => {
      initialized = true;
      applied.push('node-a');
    },
  };
}
