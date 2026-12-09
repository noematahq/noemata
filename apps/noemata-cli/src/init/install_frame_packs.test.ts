import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import {
  installFramePacks,
  removeFramePack,
  type FramePackInstallEntry,
} from './install_frame_packs.ts';
import { PackIconFileMissingError } from './pack_icon_errors.ts';

const MINIMAL_FRAME = {
  title: 'Test',
  view: { tables: {} },
  page: { '@block/fragment': null },
};

/** Where the recorded base lives: `.data/packs/@<id>/.pack.json`. */
const BASE_SEGMENTS = ['.data', 'packs'];

/**
 * Assert an installed frame equals {@link MINIMAL_FRAME} plus the stamps the
 * installer writes: the `$schema` reference (a relative path to
 * `.data/schemas/frame.json`, varying with the frame's depth under
 * `@frames/@<id>/`) and the `provenance` of the `demo` integration.
 */
function expectInstalledFrame(installed: Record<string, unknown>, expectedRef: string): void {
  const { $schema, provenance, ...rest } = installed;
  expect({ $schema, provenance }).toEqual({
    $schema: expectedRef,
    provenance: { integration: { id: 'demo' } },
  });
  expect(rest).toEqual(MINIMAL_FRAME);
}

async function makePack(root: string, files: Record<string, unknown>): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(root, 'pack-'));
  for (const [rel, contents] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, JSON.stringify(contents), 'utf-8');
  }
  return dir;
}

async function readIfPresent(absPath: string): Promise<string | null> {
  try {
    return await fsp.readFile(absPath, 'utf-8');
  } catch {
    return null;
  }
}

describe('installFramePacks', () => {
  let workRoot: string;
  let projectDir: string;

  /** `@frames/@demo/<rel>` */
  const installed = (...rel: string[]): string => path.join(projectDir, '@frames', '@demo', ...rel);
  /** `.data/packs/@demo/<rel>` */
  const base = (...rel: string[]): string =>
    path.join(projectDir, ...BASE_SEGMENTS, '@demo', ...rel);

  function entry(packDir: string): FramePackInstallEntry {
    return {
      integrationId: 'demo',
      version: '1.2.3',
      packDir: '@demo',
      integrationName: 'Demo',
      integrationIcon: null,
      pack: { dir: packDir },
    };
  }

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-fp-'));
    projectDir = path.join(workRoot, 'project');
    await fsp.mkdir(projectDir, { recursive: true });
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('copies frame files into @frames/@<id>/ and records the base under .data/', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });

    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result).toEqual({
      written: ['@frames/@demo/dashboard.frame.json'],
      skipped: 0,
      removed: [],
      kept: [],
    });

    expectInstalledFrame(
      JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8')),
      '../../.data/schemas/frame.json',
    );

    const manifest = JSON.parse(await fsp.readFile(base('.pack.json'), 'utf-8'));
    expect(manifest.integrationId).toBe('demo');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0].path).toBe('dashboard.frame.json');
    expect(manifest.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    // `syncPackFiles` publishes the manifest, not the install.
    expect(await readIfPresent(installed('.pack.json'))).toBeNull();
  });

  it('installs a pack at a directory the project named', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });

    const result = await installFramePacks(
      [{ ...entry(packDir), integrationId: 'acme/demo', packDir: 'acme/demo' }],
      projectDir,
    );

    expect(result.written).toEqual(['@frames/acme/demo/dashboard.frame.json']);
    expect(
      await readIfPresent(path.join(projectDir, '@frames', 'acme', 'demo', 'dashboard.frame.json')),
    ).not.toBeNull();
  });

  it('installs core routes without replacing user routes', async () => {
    const packDir = await makePack(workRoot, { 'detections/index.frame.json': MINIMAL_FRAME });
    const userPage = path.join(projectDir, '@frames', '+', 'notes', 'index.page.json');
    await fsp.mkdir(path.dirname(userPage), { recursive: true });
    await fsp.writeFile(userPage, '{"title":"Notes"}', 'utf-8');

    const result = await installFramePacks(
      [{ ...entry(packDir), integrationId: ROOT_LAYER_PACK_ID, packDir: ROOT_LAYER_PACK_ID }],
      projectDir,
    );

    expect({
      written: result.written,
      base: JSON.parse(
        (await readIfPresent(path.join(projectDir, ...BASE_SEGMENTS, '+', '.pack.json'))) ?? 'null',
      ),
      user: await readIfPresent(userPage),
    }).toEqual({
      written: ['@frames/+/detections/index.frame.json'],
      base: {
        integrationId: '+',
        version: '1.2.3',
        title: 'Demo',
        icon: null,
        schemaVersion: SERVED_SCHEMA_VERSIONS.newest,
        files: [{ path: 'detections/index.frame.json', sha256: expect.any(String) }],
      },
      user: '{"title":"Notes"}',
    });
  });

  it('skips writes when the on-disk content already matches the source', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });

    await installFramePacks([entry(packDir)], projectDir);
    const firstMtime = (await fsp.stat(installed('dashboard.frame.json'))).mtimeMs;

    // Small delay so any rewrite would produce a different mtime.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await installFramePacks([entry(packDir)], projectDir);

    expect(second).toEqual({ written: [], skipped: 1, removed: [], kept: [] });
    expect((await fsp.stat(installed('dashboard.frame.json'))).mtimeMs).toBe(firstMtime);
  });

  it('applies a clean upstream change', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    await installFramePacks([entry(packDir)], projectDir);

    await fsp.writeFile(
      path.join(packDir, 'dashboard.frame.json'),
      JSON.stringify({ ...MINIMAL_FRAME, title: 'Upstream v2' }),
      'utf-8',
    );
    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result.written).toEqual(['@frames/@demo/dashboard.frame.json']);
    expect(JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8')).title).toBe(
      'Upstream v2',
    );
  });

  describe('a local edit', () => {
    /** Install, then edit the installed file so it diverges from the recorded base. */
    async function installThenEdit(): Promise<FramePackInstallEntry> {
      const packDir = await makePack(workRoot, {
        'dashboard.frame.json': MINIMAL_FRAME,
        'other.frame.json': MINIMAL_FRAME,
      });
      const packEntry = entry(packDir);
      await installFramePacks([packEntry], projectDir);
      await fsp.writeFile(installed('dashboard.frame.json'), '{"title": "user edit"}', 'utf-8');
      return packEntry;
    }

    it('is overwritten by default', async () => {
      const packEntry = await installThenEdit();

      const result = await installFramePacks([packEntry], projectDir);

      expect(result.written).toEqual(['@frames/@demo/dashboard.frame.json']);
      expectInstalledFrame(
        JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8')),
        '../../.data/schemas/frame.json',
      );
    });

    it('preserves the edit under the keep policy while updating untouched files', async () => {
      const packEntry = await installThenEdit();
      // Upstream moves a file the user never touched.
      await fsp.writeFile(
        path.join(packEntry.pack.dir, 'other.frame.json'),
        JSON.stringify({ ...MINIMAL_FRAME, title: 'Upstream v2' }),
        'utf-8',
      );

      const result = await installFramePacks([packEntry], projectDir, { localChanges: 'keep' });

      // The policy applies per file: the edit survives and the update lands.
      expect(result.kept).toEqual(['@frames/@demo/dashboard.frame.json']);
      expect(result.written).toEqual(['@frames/@demo/other.frame.json']);
      expect(JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8'))).toEqual({
        title: 'user edit',
      });
      expect(JSON.parse(await fsp.readFile(installed('other.frame.json'), 'utf-8')).title).toBe(
        'Upstream v2',
      );
    });
  });

  describe('upstream deletions', () => {
    it('propagates a deletion when the local copy is untouched', async () => {
      const packDir = await makePack(workRoot, {
        'a.frame.json': MINIMAL_FRAME,
        'b.frame.json': MINIMAL_FRAME,
      });
      await installFramePacks([entry(packDir)], projectDir);

      await fsp.rm(path.join(packDir, 'b.frame.json'));
      const result = await installFramePacks([entry(packDir)], projectDir);

      expect(result.removed).toEqual(['@frames/@demo/b.frame.json']);
      await expect(fsp.access(installed('b.frame.json'))).rejects.toThrow();
      // The base drops it too, so it isn't resurrected as "new" next run.
      const manifest = JSON.parse(await fsp.readFile(base('.pack.json'), 'utf-8'));
      expect(manifest.files.map((f: { path: string }) => f.path)).toEqual(['a.frame.json']);
    });

    it('keeps edited files under the keep policy', async () => {
      const packDir = await makePack(workRoot, {
        'a.frame.json': MINIMAL_FRAME,
        'b.frame.json': MINIMAL_FRAME,
      });
      const packEntry = entry(packDir);
      await installFramePacks([packEntry], projectDir);

      await fsp.writeFile(installed('b.frame.json'), '{"title": "mine"}', 'utf-8');
      await fsp.rm(path.join(packDir, 'b.frame.json'));

      const result = await installFramePacks([packEntry], projectDir, { localChanges: 'keep' });

      expect(result.kept).toEqual(['@frames/@demo/b.frame.json']);
      expect(JSON.parse(await fsp.readFile(installed('b.frame.json'), 'utf-8'))).toEqual({
        title: 'mine',
      });
    });
  });

  it('keeps a local deletion under the keep policy', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    const packEntry = entry(packDir);
    await installFramePacks([packEntry], projectDir);

    await fsp.rm(installed('dashboard.frame.json'));
    const result = await installFramePacks([packEntry], projectDir, { localChanges: 'keep' });

    // The user's deletion stands.
    expect(result.kept).toEqual(['@frames/@demo/dashboard.frame.json']);
    await expect(fsp.access(installed('dashboard.frame.json'))).rejects.toThrow();
  });

  it('adopts an already-materialized pack that has no recorded base', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    // The state every existing project is in the first time it runs a build that
    // keeps its manifest under `.data/`: files present, nothing recorded.
    await fsp.mkdir(path.dirname(installed('dashboard.frame.json')), { recursive: true });
    await fsp.writeFile(installed('dashboard.frame.json'), '{"title": "pre-existing"}', 'utf-8');

    const result = await installFramePacks([entry(packDir)], projectDir);

    // The install would normally overwrite; without a base there is no way to tell an
    // untouched install from an edited one, so nothing is written.
    expect(result.kept).toEqual(['@frames/@demo/dashboard.frame.json']);
    expect(JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8'))).toEqual({
      title: 'pre-existing',
    });
    // The base is seeded, so the next run classifies normally.
    expect(await readIfPresent(base('.pack.json'))).not.toBeNull();
  });

  it('leaves a user-authored overlay in the pack dir untouched', async () => {
    // An `*.overrides.*` overlay and a `.local`-suffixed file are not shipped by
    // the pack or recorded as a base. The install plans only source and recorded
    // base files, so neither sibling is rewritten or swept as stale.
    const packDir = await makePack(workRoot, {
      'dashboard.frame.json': MINIMAL_FRAME,
      'gone.frame.json': MINIMAL_FRAME,
    });
    await installFramePacks([entry(packDir)], projectDir);

    const overrides = JSON.stringify({ title: 'Ours' });
    const local = JSON.stringify({ title: 'Mine' });
    await fsp.writeFile(installed('dashboard.frame.overrides.json'), overrides, 'utf-8');
    await fsp.writeFile(installed('dashboard.frame.local.json'), local, 'utf-8');

    // Upstream drops a file and edits another: the install that prunes and
    // rewrites is exactly the one that must not touch the overlays.
    await fsp.rm(path.join(packDir, 'gone.frame.json'));
    await fsp.writeFile(
      path.join(packDir, 'dashboard.frame.json'),
      JSON.stringify({ ...MINIMAL_FRAME, title: 'Upstream' }),
      'utf-8',
    );
    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result.removed).toEqual(['@frames/@demo/gone.frame.json']);
    expect(await readIfPresent(installed('dashboard.frame.overrides.json'))).toBe(overrides);
    expect(await readIfPresent(installed('dashboard.frame.local.json'))).toBe(local);
    // The pack base still tracks upstream — the overlays don't shield it.
    expect(JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8')).title).toBe(
      'Upstream',
    );
  });

  it('mirrors nested directories under the install dir', async () => {
    const packDir = await makePack(workRoot, { 'nested/sub/leaf.frame.json': MINIMAL_FRAME });

    await installFramePacks([entry(packDir)], projectDir);

    expectInstalledFrame(
      JSON.parse(await fsp.readFile(installed('nested', 'sub', 'leaf.frame.json'), 'utf-8')),
      '../../../../.data/schemas/frame.json',
    );
  });

  it('installs templates files alongside frames', async () => {
    const packDir = await makePack(workRoot, {
      'dashboard.frame.json': MINIMAL_FRAME,
      'shared.templates.json': {
        templates: { blocks: { primary: { reference: { '@block/fragment': null } } } },
      },
    });

    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result.written).toEqual([
      '@frames/@demo/dashboard.frame.json',
      '@frames/@demo/shared.templates.json',
    ]);
    expect(
      JSON.parse(await fsp.readFile(installed('shared.templates.json'), 'utf-8')).templates.blocks
        .primary,
    ).toBeTruthy();
  });

  it('installs page files and stamps them with the page schema', async () => {
    const packDir = await makePack(workRoot, {
      'services/index.frame.json': MINIMAL_FRAME,
      'services/logs.page.json': { title: 'Logs', page: { '@block/fragment': null } },
    });

    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result.written).toEqual([
      '@frames/@demo/services/index.frame.json',
      '@frames/@demo/services/logs.page.json',
    ]);
    const page = JSON.parse(await fsp.readFile(installed('services', 'logs.page.json'), 'utf-8'));
    expect(page.$schema).toBe('../../../.data/schemas/page.json');
    expect(page.title).toBe('Logs');
  });

  it('replaces a provenance stamp that the source pack carries', async () => {
    const packDir = await makePack(workRoot, {
      'dashboard.frame.json': { ...MINIMAL_FRAME, provenance: { integration: { id: 'other' } } },
    });

    await installFramePacks([entry(packDir)], projectDir);

    const frame = JSON.parse(await fsp.readFile(installed('dashboard.frame.json'), 'utf-8'));
    expectInstalledFrame(frame, '../../.data/schemas/frame.json');
  });

  it('copies .md docs verbatim, without a $schema stamp', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    await fsp.writeFile(path.join(packDir, 'guide.md'), '# Guide\n', 'utf-8');

    const result = await installFramePacks([entry(packDir)], projectDir);

    expect(result.written).toEqual([
      '@frames/@demo/dashboard.frame.json',
      '@frames/@demo/guide.md',
    ]);
    expect(await fsp.readFile(installed('guide.md'), 'utf-8')).toBe('# Guide\n');
  });

  it('copies .json data files verbatim, without a $schema stamp', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    const data = JSON.stringify({ prices: [1, 2, 3] });
    await fsp.writeFile(path.join(packDir, 'cloud_pricing.json'), data, 'utf-8');

    await installFramePacks([entry(packDir)], projectDir);

    const content = await fsp.readFile(installed('cloud_pricing.json'), 'utf-8');
    expect(JSON.parse(content)).toEqual({ prices: [1, 2, 3] });
    expect(JSON.parse(content).$schema).toBeUndefined();
  });

  it('copies the icon file an integration declares', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await fsp.writeFile(path.join(packDir, 'icon.svg'), svg, 'utf-8');

    await installFramePacks(
      [{ ...entry(packDir), integrationIcon: { file: 'icon.svg' } }],
      projectDir,
    );

    expect({
      icon: await fsp.readFile(installed('icon.svg'), 'utf-8'),
      recorded: JSON.parse(await fsp.readFile(base('.pack.json'), 'utf-8')).icon,
    }).toEqual({ icon: svg, recorded: { file: 'icon.svg' } });
  });

  it('refuses an icon file that the pack does not contain', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    await fsp.writeFile(path.join(packDir, 'light.svg'), '<svg/>', 'utf-8');
    const icons = [{ file: 'icon.svg' }, { file: { light: 'light.svg', dark: 'dark.svg' } }];

    const errors = await Promise.all(
      icons.map((integrationIcon) =>
        installFramePacks([{ ...entry(packDir), integrationIcon }], projectDir).catch(
          (error: unknown) => error,
        ),
      ),
    );
    expect(errors.map((error) => PackIconFileMissingError.is(error) && error.file)).toEqual([
      'icon.svg',
      'dark.svg',
    ]);
  });

  it('ignores files that are not frames, templates, docs, data, or SVG images', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    await fsp.writeFile(path.join(packDir, 'notes.txt'), 'hello', 'utf-8');

    await installFramePacks([entry(packDir)], projectDir);

    await expect(fsp.access(installed('notes.txt'))).rejects.toThrow();
  });

  it('unions overlay roots into the pack, later roots winning on collision', async () => {
    const packDir = await makePack(workRoot, {
      'dashboard.frame.json': MINIMAL_FRAME,
      'shared.templates.json': { templates: {} },
    });
    const overlayDir = await makePack(workRoot, {
      'docs/index.md': {},
      'shared.templates.json': { templates: { blocks: {} } },
    });
    await fsp.writeFile(path.join(overlayDir, 'docs', 'index.md'), '# Guides\n', 'utf-8');
    const missingOverlay = path.join(workRoot, 'does-not-exist');

    const result = await installFramePacks(
      [
        {
          integrationId: 'demo',
          version: '1.2.3',
          packDir: '@demo',
          integrationName: 'Demo',
          integrationIcon: null,
          pack: { dir: packDir, overlays: [overlayDir, missingOverlay] },
        },
      ],
      projectDir,
    );

    expect(result.written).toEqual([
      '@frames/@demo/dashboard.frame.json',
      '@frames/@demo/docs/index.md',
      '@frames/@demo/shared.templates.json',
    ]);
    expect(await fsp.readFile(installed('docs', 'index.md'), 'utf-8')).toBe('# Guides\n');
    // The overlay's copy of the colliding file wins.
    expect(JSON.parse(await fsp.readFile(installed('shared.templates.json'), 'utf-8'))).toEqual({
      $schema: '../../.data/schemas/templates.json',
      provenance: { integration: { id: 'demo' } },
      templates: { blocks: {} },
    });
    const manifest = JSON.parse(await fsp.readFile(base('.pack.json'), 'utf-8'));
    expect(manifest.files.map((f: { path: string }) => f.path)).toEqual([
      'dashboard.frame.json',
      'docs/index.md',
      'shared.templates.json',
    ]);
  });

  it('ships docs in a pack subdir (the noemata @docs layout)', async () => {
    const packDir = await makePack(workRoot, { 'dashboard.frame.json': MINIMAL_FRAME });
    await fsp.mkdir(path.join(packDir, 'docs'), { recursive: true });
    await fsp.writeFile(path.join(packDir, 'docs', 'index.md'), '# Guides\n', 'utf-8');

    const result = await installFramePacks(
      [
        {
          integrationId: 'noemata',
          version: '1.2.3',
          packDir: '@noemata',
          integrationName: 'Noemata',
          integrationIcon: null,
          pack: { dir: packDir },
        },
      ],
      projectDir,
    );

    expect(result.written).toEqual([
      '@frames/@noemata/dashboard.frame.json',
      '@frames/@noemata/docs/index.md',
    ]);
    expect(
      await fsp.readFile(path.join(projectDir, '@frames', '@noemata', 'docs', 'index.md'), 'utf-8'),
    ).toBe('# Guides\n');
  });
});

describe('removeFramePack', () => {
  let workRoot: string;
  let projectDir: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-fp-rm-'));
    projectDir = path.join(workRoot, 'project');
    await fsp.mkdir(projectDir, { recursive: true });
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('removes the installed files and the recorded base', async () => {
    const packDir = await makePack(workRoot, {
      'a.frame.json': MINIMAL_FRAME,
      'nested/b.frame.json': MINIMAL_FRAME,
    });
    await installFramePacks(
      [
        {
          integrationId: 'demo',
          version: '1.2.3',
          packDir: '@demo',
          integrationName: 'Demo',
          integrationIcon: null,
          pack: { dir: packDir },
        },
      ],
      projectDir,
    );

    const result = await removeFramePack('@demo', projectDir);

    expect(result.removed).toBe(2);
    await expect(fsp.access(path.join(projectDir, '@frames', '@demo'))).rejects.toThrow();
    await expect(fsp.access(path.join(projectDir, ...BASE_SEGMENTS, '@demo'))).rejects.toThrow();
  });

  it('no-ops when no manifest exists', async () => {
    expect(await removeFramePack('@demo', projectDir)).toEqual({ removed: 0 });
  });

  it('ignores manifest entries that escape the install dir', async () => {
    const sentinel = path.join(workRoot, 'outside.txt');
    await fsp.writeFile(sentinel, 'do not delete', 'utf-8');
    const baseDir = path.join(projectDir, ...BASE_SEGMENTS, '@demo');
    await fsp.mkdir(baseDir, { recursive: true });
    await fsp.writeFile(
      path.join(baseDir, '.pack.json'),
      JSON.stringify({
        integrationId: 'demo',
        packDir: '@demo',
        files: [{ path: '../../../outside.txt', sha256: 'x' }],
      }),
      'utf-8',
    );

    await removeFramePack('@demo', projectDir);

    expect(await fsp.readFile(sentinel, 'utf-8')).toBe('do not delete');
  });
});
