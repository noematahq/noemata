import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { serializeDiagnosticsById } from '@noemata/frames/shared/testing/serialize_diagnostics.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { framePackPaths } from './frame_pack_paths.ts';
import { installFramePacks, removeFramePack } from './install_frame_packs.ts';
import { syncPackFiles } from './sync_pack_files.ts';

const FRAME = { view: { tables: {} } };

describe('syncPackFiles: published manifest', () => {
  let workRoot: string;
  let projectDir: string;
  let installDir: string;
  let cacheDir: string;

  const read = (file: string): Promise<string | null> =>
    fsp.readFile(file, 'utf-8').catch(() => null);
  const published = (): Promise<string | null> => read(path.join(installDir, '.pack.json'));
  const packDir = (): string => path.join(workRoot, 'pack');

  /** Installs the pack source under `workRoot/pack` as the pack `@demo`. */
  function install(): Promise<unknown> {
    return installFramePacks(
      [
        {
          integrationId: 'demo',
          version: '1.2.3',
          packDir: '@demo',
          integrationName: 'Demo',
          integrationIcon: 'box',
          pack: { dir: packDir() },
        },
      ],
      projectDir,
      { report: false },
    );
  }

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-published-pack-'));
    projectDir = path.join(workRoot, 'project');
    ({ installDir, cacheDir } = framePackPaths(projectDir, '@demo'));
    await fsp.mkdir(path.join(packDir(), 'services'), { recursive: true });
    await fsp.writeFile(
      path.join(packDir(), 'services', 'index.frame.json'),
      JSON.stringify(FRAME),
    );
    await install();
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('publishes the recorded manifest', async () => {
    await syncPackFiles(projectDir);

    expect(await published()).toBe(await read(path.join(cacheDir, '.pack.json')));
    expect(JSON.parse((await published())!)).toEqual({
      integrationId: 'demo',
      version: '1.2.3',
      title: 'Demo',
      icon: 'box',
      schemaVersion: SERVED_SCHEMA_VERSIONS.newest,
      files: [
        { path: 'services/index.frame.json', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    });
  });

  it('publishes no manifest recorded without a version', async () => {
    await syncPackFiles(projectDir);
    await fsp.writeFile(
      path.join(cacheDir, '.pack.json'),
      JSON.stringify({ integrationId: 'demo', files: [] }),
    );

    await syncPackFiles(projectDir);

    expect(await published()).toBeNull();
  });

  it('removes the published manifest with the pack', async () => {
    await syncPackFiles(projectDir);

    await removeFramePack('@demo', projectDir);

    expect(await published()).toBeNull();
  });

  it('drops the recorded manifest of a deleted pack directory', async () => {
    await syncPackFiles(projectDir);
    await fsp.rm(installDir, { recursive: true });

    await syncPackFiles(projectDir);

    expect({
      installDir: await fsp.readdir(installDir).catch(() => null),
      cacheDir: await fsp.readdir(cacheDir).catch(() => null),
    }).toEqual({ installDir: null, cacheDir: null });
  });

  it('reports edited and deleted pack files when validating the checkout', async () => {
    await fsp.writeFile(
      path.join(packDir(), 'services', 'logs.page.json'),
      JSON.stringify({ title: 'Logs', page: { '@block/fragment': null } }),
    );
    await install();
    await syncPackFiles(projectDir);
    await fsp.writeFile(
      path.join(installDir, 'services', 'index.frame.json'),
      JSON.stringify(FRAME),
    );
    await fsp.rm(path.join(installDir, 'services', 'logs.page.json'));
    const lifetime = new AbortController();

    try {
      const store = await openCheckoutFrameStore(
        { dir: projectDir, signal: lifetime.signal },
        { dialect: TEST_VIEW_DIALECT, credentials: null, planner: null },
      );
      const { diagnostics } = await store.validateAll();

      expect(serializeDiagnosticsById(diagnostics.errors)).toEqual({
        '@frames/@demo/services/index.frame.json': [
          '- "@frames/@demo/services/index.frame.json" differs from the file that pack "demo" installed. Revert the edit and make the change in "@frames/@demo/services/index.frame.overrides.json".',
        ],
        '@frames/@demo/services/logs.page.json': [
          '- "@frames/@demo/services/logs.page.json", which pack "demo" installed, is missing. Restore the file.',
        ],
      });
    } finally {
      lifetime.abort();
    }
  });
});
