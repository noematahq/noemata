import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PACK_MANIFEST_FILENAME } from '@noemata/frames-store/pack_manifest.ts';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { PACKS_DIR, STATE_DIR } from '../project/project_paths.ts';
import {
  framePackPaths,
  listMaterializedFramePackDirs,
  shippedPackDir,
} from './frame_pack_paths.ts';

describe('shippedPackDir', () => {
  it('prefixes an id with @ and installs the root layer at `@frames/+/`', () => {
    expect(shippedPackDir('codex')).toBe('@codex');
    expect(shippedPackDir(ROOT_LAYER_PACK_ID)).toBe('+');
  });
});

describe('listMaterializedFramePackDirs', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-pack-ids-'));
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
  });

  async function materialize(packDir: string, withManifest: boolean): Promise<void> {
    const { installDir, cacheDir } = framePackPaths(projectDir, packDir);
    await fsp.mkdir(installDir, { recursive: true });
    if (withManifest) {
      await fsp.mkdir(cacheDir, { recursive: true });
      await fsp.writeFile(
        path.join(cacheDir, PACK_MANIFEST_FILENAME),
        JSON.stringify({ integrationId: packDir, files: [] }),
      );
    }
  }

  it('lists every top-level @ directory and other directories recorded by an install', async () => {
    await materialize('@noemata', true);
    await materialize('@codex', false);
    await materialize('docker', true);
    await materialize('acme/kubernetes', true);
    // This pack is nested below a shipped pack directory.
    await materialize('@noemata/integration-docker', true);
    // Without a manifest, these directories may contain pack content or user frames.
    await materialize('@noemata/docs', false);
    await materialize('services', false);

    expect((await listMaterializedFramePackDirs(projectDir)).sort()).toEqual([
      '@codex',
      '@noemata',
      '@noemata/integration-docker',
      'acme/kubernetes',
      'docker',
    ]);
    expect(framePackPaths(projectDir, 'acme/kubernetes').cacheDir).toBe(
      path.join(projectDir, STATE_DIR, PACKS_DIR, 'acme/kubernetes'),
    );
  });

  it('lists the root layer after an install records its manifest', async () => {
    // User routes do not create a pack manifest.
    await materialize(ROOT_LAYER_PACK_ID, false);
    expect(await listMaterializedFramePackDirs(projectDir)).toEqual([]);

    await materialize(ROOT_LAYER_PACK_ID, true);
    expect(await listMaterializedFramePackDirs(projectDir)).toEqual(['+']);
  });
});
