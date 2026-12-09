import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn(), step: vi.fn() },
}));

import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { addIntegration } from './add.ts';
import type { PublishedRelease } from './compatible_release.ts';
import { listIntegrations } from './list.ts';
import { removeIntegration } from './remove.ts';

const PACKAGE = '@acme/noemata-demo';

/** Registry results with no release declaring a compatibility range. */
const noReleases = async (): Promise<PublishedRelease[]> => [];

describe('noemata integration add / remove / list', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-integrations-cmd-'));
    await fsp.writeFile(path.join(projectDir, 'noemata.json'), '{}\n');
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
  });

  const project = (config: Project['config']): Project => ({
    name: 'p',
    dir: projectDir,
    config,
    local: {},
    worktreeName: null,
  });

  async function written(): Promise<unknown> {
    return JSON.parse(await fsp.readFile(path.join(projectDir, 'noemata.json'), 'utf-8'));
  }

  /** An `install` that writes a fake package into the project's node_modules. */
  async function fakeInstall(
    _manager: string,
    dir: string,
    spec: string,
    id = 'demo',
  ): Promise<void> {
    const packageDir = path.join(dir, 'node_modules', PACKAGE);
    await fsp.mkdir(packageDir, { recursive: true });
    await fsp.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        name: PACKAGE,
        version: spec.includes('@', 1) ? spec.slice(spec.lastIndexOf('@') + 1) : '0.0.1',
        noemata: {
          id,
          name: 'Demo',
          description: 'demo',
          category: 'host',
          signals: [],
          compatibility: '*',
        },
      }),
    );
  }

  it('records a shipped integration by id without installing anything', async () => {
    const install = vi.fn();
    const next = await addIntegration(project({}), 'codex', { install });

    expect(install).not.toHaveBeenCalled();
    expect(next.config.integrations?.installed).toEqual({ codex: {} });
    expect(await written()).toMatchObject({
      integrations: { installed: { codex: {} } },
    });
  });

  it('installs a package with the project package manager and enables the id it declares', async () => {
    const install = vi.fn(fakeInstall);
    const next = await addIntegration(project({}), `${PACKAGE}@1.2.0`, { install });

    expect(install).toHaveBeenCalledWith('npm', projectDir, `${PACKAGE}@1.2.0`);
    expect(next.config.integrations).toEqual({
      packages: { [PACKAGE]: {} },
      installed: { demo: {} },
    });
    expect(JSON.parse(await fsp.readFile(path.join(projectDir, 'package.json'), 'utf-8'))).toEqual({
      private: true,
    });
  });

  it('installs the newest release that supports this Noemata when no version is given', async () => {
    const install = vi.fn(fakeInstall);
    const listReleases = vi.fn(async (): Promise<PublishedRelease[]> => [
      { version: '1.0.0', 'noemata.compatibility': '>=0.1.0-0 <1.0.0' },
      { version: '1.1.0', 'noemata.compatibility': '>=0.1.0-0 <1.0.0' },
      { version: '2.0.0', 'noemata.compatibility': '>=99.0.0' },
    ]);
    const next = await addIntegration(project({}), PACKAGE, { install, listReleases });

    expect(listReleases).toHaveBeenCalledWith(projectDir, PACKAGE);
    expect(install).toHaveBeenCalledWith('npm', projectDir, `${PACKAGE}@1.1.0`);
    expect(next.config.integrations?.installed).toEqual({ demo: {} });
  });

  it('installs nothing when no release supports this Noemata', async () => {
    const install = vi.fn(fakeInstall);
    const listReleases = async (): Promise<PublishedRelease[]> => [
      { version: '2.0.0', 'noemata.compatibility': '>=99.0.0' },
    ];
    await expect(addIntegration(project({}), PACKAGE, { install, listReleases })).rejects.toThrow(
      GracefulExitError,
    );

    expect(install).not.toHaveBeenCalled();
    expect(clack.log.error).toHaveBeenCalledWith(
      expect.stringContaining(`No release of ${PACKAGE} supports Noemata`),
    );
    expect(await written()).toEqual({});
  });

  const BUNDLE = '@acme/noemata-bundle';

  /** An `install` that writes a package providing two integrations into the project's node_modules. */
  async function fakeInstallBundle(_manager: string, dir: string): Promise<void> {
    const packageDir = path.join(dir, 'node_modules', BUNDLE);
    await fsp.mkdir(packageDir, { recursive: true });
    const integration = (name: string) => ({
      name,
      description: name,
      category: 'host',
      signals: [],
    });
    await fsp.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        name: BUNDLE,
        version: '2.0.0',
        noemata: {
          compatibility: '*',
          integrations: { base: integration('Base'), extra: integration('Extra') },
        },
      }),
    );
  }

  it('records a package providing several integrations without enabling any, then enables one by id', async () => {
    const install = vi.fn(fakeInstallBundle);
    const withPackage = await addIntegration(project({}), BUNDLE, {
      install,
      listReleases: noReleases,
    });
    expect(withPackage.config.integrations).toEqual({ packages: { [BUNDLE]: {} } });

    const withBase = await addIntegration(withPackage, 'base', { install });
    expect(install).toHaveBeenCalledTimes(1);
    expect(withBase.config.integrations).toEqual({
      packages: { [BUNDLE]: {} },
      installed: { base: {} },
    });

    const listing = await listIntegrations(withBase);
    const byId = Object.fromEntries(listing.map((entry) => [entry.id, entry]));
    expect(byId.base).toEqual({
      id: 'base',
      name: 'Base',
      source: `${BUNDLE}@2.0.0`,
      status: 'enabled',
    });
    expect(byId.extra.status).toBe('available');
  });

  it('removes a package together with every id it provided', async () => {
    await fakeInstallBundle('npm', projectDir);
    const uninstall = vi.fn();
    const next = await removeIntegration(
      project({
        integrations: { packages: { [BUNDLE]: {} }, installed: { base: {}, codex: {} } },
      }),
      BUNDLE,
      { uninstall },
    );
    expect(uninstall).toHaveBeenCalledWith('npm', projectDir, BUNDLE);
    expect(next.config.integrations).toEqual({ installed: { codex: {} } });
  });

  it('records a package that does not load under packages only', async () => {
    const install = vi.fn(async (_manager: string, dir: string) => {
      const packageDir = path.join(dir, 'node_modules', PACKAGE);
      await fsp.mkdir(packageDir, { recursive: true });
      await fsp.writeFile(
        path.join(packageDir, 'package.json'),
        JSON.stringify({
          name: PACKAGE,
          version: '0.0.1',
          noemata: {
            id: 'demo',
            name: 'Demo',
            description: 'demo',
            category: 'host',
            signals: [],
            compatibility: '>=99.0.0',
          },
        }),
      );
    });
    const next = await addIntegration(project({}), PACKAGE, { install, listReleases: noReleases });
    expect(next.config.integrations).toEqual({ packages: { [PACKAGE]: {} } });
  });

  it('refuses a package that provides the id of a shipped integration', async () => {
    const install = vi.fn(async (manager: string, dir: string, spec: string) => {
      await fakeInstall(manager, dir, spec, 'codex');
    });
    await expect(
      addIntegration(project({}), PACKAGE, { install, listReleases: noReleases }),
    ).rejects.toThrow(GracefulExitError);
    expect(clack.log.error).toHaveBeenCalledWith(
      `${PACKAGE} provides "codex", which @noemata/integrations already provides. It stays installed but was not enabled.`,
    );
    expect(await written()).toEqual({});
  });

  it("refuses a package whose pack directory holds the user's own frames", async () => {
    await fsp.mkdir(path.join(projectDir, '@frames', 'demo'), { recursive: true });
    const install = vi.fn(async (manager: string, dir: string, spec: string) => {
      await fakeInstall(manager, dir, spec);
      const packageDir = path.join(dir, 'node_modules', PACKAGE);
      await fsp.mkdir(path.join(packageDir, 'frames'));
      const manifest = JSON.parse(
        await fsp.readFile(path.join(packageDir, 'package.json'), 'utf-8'),
      ) as { noemata: Record<string, unknown> };
      manifest.noemata.frames = './frames';
      await fsp.writeFile(path.join(packageDir, 'package.json'), JSON.stringify(manifest));
    });
    await expect(
      addIntegration(project({}), PACKAGE, { install, listReleases: noReleases }),
    ).rejects.toThrow(GracefulExitError);
    expect(clack.log.error).toHaveBeenCalledWith(
      expect.stringContaining(
        '@frames/demo/, which already holds files that no integration installed',
      ),
    );
    expect(await written()).toEqual({});
  });

  it('keeps existing settings when the integration is already enabled', async () => {
    const next = await addIntegration(
      project({ integrations: { installed: { codex: { any: 1 } } } }),
      'codex',
      { install: vi.fn() },
    );
    expect(next.config.integrations?.installed).toEqual({ codex: { any: 1 } });
  });

  it('removes a package from installed and packages and uninstalls it', async () => {
    await fakeInstall('npm', projectDir, PACKAGE);
    const uninstall = vi.fn();
    const next = await removeIntegration(
      project({
        integrations: {
          packages: { [PACKAGE]: { trusted: true } },
          installed: { codex: {}, demo: {} },
        },
      }),
      PACKAGE,
      { uninstall },
    );

    expect(uninstall).toHaveBeenCalledWith('npm', projectDir, PACKAGE);
    expect(next.config.integrations).toEqual({ installed: { codex: {} } });
  });

  it('drops a shipped integration without touching the package manager', async () => {
    const uninstall = vi.fn();
    const next = await removeIntegration(
      project({ integrations: { installed: { codex: {} } } }),
      'codex',
      { uninstall },
    );
    expect(uninstall).not.toHaveBeenCalled();
    expect(next.config.integrations).toEqual({ installed: {} });
  });

  it('leaves the package manager alone for an id that is not enabled', async () => {
    const uninstall = vi.fn();
    const next = await removeIntegration(
      project({ integrations: { installed: { codex: {} } } }),
      'codx',
      { uninstall },
    );
    expect(uninstall).not.toHaveBeenCalled();
    expect(next.config.integrations).toEqual({ installed: { codex: {} } });
  });

  it('lists shipped, installed, and skipped integrations', async () => {
    await fakeInstall('npm', projectDir, `${PACKAGE}@1.2.0`);
    const listing = await listIntegrations(
      project({
        integrations: {
          packages: { [PACKAGE]: {}, '@acme/missing': {} },
          installed: { codex: {}, demo: {} },
        },
      }),
    );
    const byId = Object.fromEntries(listing.map((entry) => [entry.id, entry]));
    expect(byId.codex).toEqual({
      id: 'codex',
      name: 'Codex',
      source: 'shipped',
      status: 'enabled',
    });
    expect(byId.clickhouse.status).toBe('enabled');
    expect(byId.noemata.status).toBe('enabled');
    expect(byId.demo).toEqual({
      id: 'demo',
      name: 'Demo',
      source: `${PACKAGE}@1.2.0`,
      status: 'enabled',
    });
    expect(byId['@acme/missing'].status).toContain(
      'skipped: package "@acme/missing" is not installed',
    );
    // `codex` requires `hostmetrics`, so the hidden integration is enabled.
    expect(byId.hostmetrics?.status).toBe('enabled');
  });
});
