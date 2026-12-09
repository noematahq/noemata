import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCliVersion } from '../version.ts';
import { loadProjectIntegrations } from './load_integrations.ts';

const PACKAGE = '@acme/noemata-demo';

describe('loadProjectIntegrations', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-load-')));
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
  });

  /** Write a package into the project's `node_modules`. */
  async function installPackage(
    overrides: Record<string, unknown> = {},
    entry = "export default { probe: async () => ({ available: true, detail: 'demo' }) };\n",
  ): Promise<string> {
    const dir = path.join(projectDir, 'node_modules', PACKAGE);
    await fsp.mkdir(path.join(dir, 'frames'), { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: PACKAGE,
        version: '1.2.0',
        type: 'module',
        exports: './index.js',
        noemata: {
          id: 'demo',
          name: 'Demo',
          description: 'A demo integration',
          category: 'host',
          signals: ['metrics'],
          compatibility: '*',
          frames: './frames',
          settings: './settings.schema.json',
        },
        ...overrides,
      }),
    );
    await fsp.writeFile(path.join(dir, 'index.js'), entry);
    await fsp.writeFile(
      path.join(dir, 'settings.schema.json'),
      JSON.stringify({ type: 'object', properties: { flag: { type: 'boolean' } } }),
    );
    return dir;
  }

  it('loads a package from node_modules under the id its manifest declares', async () => {
    const dir = await installPackage();
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);

    expect(problems).toEqual([]);
    const demo = integrations.find((integration) => integration.id === 'demo');
    expect(demo).toMatchObject({
      id: 'demo',
      packDir: 'demo',
      packageName: PACKAGE,
      version: '1.2.0',
      source: 'package',
      packageDir: dir,
      framesDir: path.join(dir, 'frames'),
      skillsDir: null,
      manifest: { required: false, hidden: false },
    });
    expect(demo?.settingsSchema).toEqual({
      type: 'object',
      properties: { flag: { type: 'boolean' } },
    });
    expect(demo?.manifest.name).toBe('Demo');
    await expect(
      demo?.definition.probe?.({
        platform: 'linux',
        arch: 'arm64',
        home: projectDir,
        workspaceDir: projectDir,
        packageDir: dir,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      }),
    ).resolves.toEqual({ available: true, detail: 'demo' });
  });

  it('keeps the vendored integrations alongside', async () => {
    await installPackage();
    const { integrations } = await loadProjectIntegrations(projectDir, [PACKAGE, 'codex']);
    expect(integrations.map((integration) => integration.id)).toContain('codex');
    expect(integrations.map((integration) => integration.id)).toContain('demo');
  });

  it('reports a package that is not installed', async () => {
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(integrations.map((integration) => integration.id)).not.toContain('demo');
    expect(problems).toEqual([
      { id: PACKAGE, reason: expect.stringContaining('is not installed') },
    ]);
  });

  it('reports a package whose compatibility range excludes this Noemata', async () => {
    await installPackage({
      noemata: {
        id: 'demo',
        name: 'Demo',
        description: 'A demo integration',
        category: 'host',
        signals: [],
        compatibility: '>=99.0.0',
      },
    });
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain('supports Noemata >=99.0.0');
    expect(problems[0]?.reason).toContain(getCliVersion());
  });

  it('reports a package whose SDK peer range excludes the bundled SDK', async () => {
    await installPackage({ peerDependencies: { '@noemata/integration-sdk': '^99' } });
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain('needs @noemata/integration-sdk ^99');
  });

  it('loads a package linked from a workspace, whose ranges are still the workspace protocol', async () => {
    await installPackage({
      noemata: {
        id: 'demo',
        name: 'Demo',
        description: 'A demo integration',
        category: 'host',
        signals: [],
        compatibility: 'workspace:^',
      },
      peerDependencies: { '@noemata/integration-sdk': 'workspace:>=0.1.0' },
    });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems).toEqual([]);
    expect(integrations.map((integration) => integration.id)).toContain('demo');
  });

  it('reports an invalid manifest', async () => {
    await installPackage({ noemata: { name: 'Demo' } });
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain('invalid integration manifest');
  });

  it('reports an entry module that exports no definition', async () => {
    await installPackage({}, 'export default 42;\n');
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain('does not default-export an integration definition');
  });

  it('reports a package whose entry module fails to import', async () => {
    await installPackage({}, "throw new Error('boom at import');\n");
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(integrations.map((integration) => integration.id)).not.toContain('demo');
    expect(problems).toEqual([
      { id: PACKAGE, reason: `package "${PACKAGE}" failed to load: boom at import` },
    ]);
  });

  it('reports a malformed package.json', async () => {
    const dir = await installPackage();
    await fsp.writeFile(path.join(dir, 'package.json'), '{ "name": ');
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain(`package "${PACKAGE}" failed to load`);
  });

  it('reports a revision_settings key that the settings schema does not declare', async () => {
    const manifest = {
      id: 'demo',
      name: 'Demo',
      description: 'A demo integration',
      category: 'host',
      signals: ['metrics'],
      compatibility: '*',
      settings: './settings.schema.json',
    };
    await installPackage({ noemata: { ...manifest, revision_settings: ['flag', 'version'] } });
    const undeclared = await loadProjectIntegrations(projectDir, [PACKAGE]);
    await installPackage({ noemata: { ...manifest, revision_settings: ['flag'] } });
    const declared = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect({
      undeclared: undeclared.problems.map(({ reason }) => reason),
      declared: declared.integrations.find(({ id }) => id === 'demo')?.manifest.revision_settings,
    }).toEqual({
      undeclared: [
        'integration "demo": "revision_settings" lists "version", which the settings schema does not declare',
      ],
      declared: ['flag'],
    });
  });

  it('reports a settings schema the manifest names but the package lacks', async () => {
    const dir = await installPackage();
    await fsp.rm(path.join(dir, 'settings.schema.json'));
    const { problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems[0]?.reason).toContain('settings.schema.json');
  });

  /** Write a package with several integrations into the project's `node_modules`. */
  async function installBundle(
    name: string,
    integrations: Record<string, Record<string, unknown>>,
  ): Promise<void> {
    const dir = path.join(projectDir, 'node_modules', name);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name,
        version: '3.0.0',
        type: 'module',
        exports: { './base': './base.js' },
        noemata: { compatibility: '*', integrations },
      }),
    );
    await fsp.writeFile(
      path.join(dir, 'base.js'),
      "export default { probe: async () => ({ available: true, detail: 'base' }) };\n",
    );
  }

  const BASE = {
    name: 'Base',
    description: 'Shared views',
    category: 'opentelemetry',
    signals: [],
    required: true,
    entry: './base',
  };
  const EXTRA = { name: 'Extra', description: 'More views', category: 'host', signals: [] };

  it('loads every integration of a package that provides several', async () => {
    await installBundle('@acme/noemata-bundle', { base: BASE, extra: EXTRA });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@acme/noemata-bundle',
    ]);

    expect(problems).toEqual([]);
    const loaded = integrations.filter((entry) => entry.packageName === '@acme/noemata-bundle');
    expect(
      loaded.map(({ id, packDir, source, manifest, definition }) => ({
        id,
        packDir,
        source,
        required: manifest.required,
        hasProbe: definition.probe !== undefined,
      })),
    ).toEqual([
      { id: 'base', packDir: 'base', source: 'package', required: true, hasProbe: true },
      { id: 'extra', packDir: 'extra', source: 'package', required: false, hasProbe: false },
    ]);
  });

  it('replaces the shipped integrations with an installed copy of their package', async () => {
    await installBundle('@noemata/integrations', { claude_code: EXTRA });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@noemata/integrations',
    ]);

    expect(problems).toEqual([]);
    expect(integrations.map(({ id, packDir, source }) => ({ id, packDir, source }))).toEqual([
      { id: 'claude_code', packDir: '@claude_code', source: 'package' },
    ]);
  });

  it('keeps the shipped integrations when the installed copy of their package fails to load', async () => {
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@noemata/integrations',
    ]);

    expect(problems).toEqual([
      {
        id: '@noemata/integrations',
        reason: expect.stringContaining('is not installed'),
      },
    ]);
    expect(problems[0]?.reason).toContain('using the copy this Noemata ships');
    expect(integrations.find((entry) => entry.id === 'codex')?.source).toBe('vendored');
  });

  it('keeps a shipped integration and reports a package that provides its id', async () => {
    await installBundle('@acme/noemata-bundle', { codex: EXTRA });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@acme/noemata-bundle',
    ]);

    expect(problems).toEqual([
      {
        id: '@acme/noemata-bundle',
        reason: 'provides "codex", which @noemata/integrations already provides',
      },
    ]);
    expect(
      integrations.filter((entry) => entry.id === 'codex').map((entry) => entry.source),
    ).toEqual(['vendored']);
  });

  it('gives an id that two packages provide to neither and reports both', async () => {
    await installBundle('@acme/noemata-bundle', { shared: EXTRA, extra: EXTRA });
    await installBundle('@acme/noemata-other', { shared: EXTRA });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@acme/noemata-bundle',
      '@acme/noemata-other',
    ]);

    expect(problems).toEqual([
      {
        id: '@acme/noemata-bundle',
        reason:
          'provides "shared", which @acme/noemata-other also provides; remove one of the packages',
      },
      {
        id: '@acme/noemata-other',
        reason:
          'provides "shared", which @acme/noemata-bundle also provides; remove one of the packages',
      },
    ]);
    expect(integrations.filter((entry) => entry.source === 'package').map(({ id }) => id)).toEqual([
      'extra',
    ]);
  });

  // The `+` route segment is not a valid integration ID.
  it('rejects the reserved core pack ID', async () => {
    await installBundle('@acme/noemata-bundle', { core: EXTRA, extra: EXTRA });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [
      '@acme/noemata-bundle',
    ]);

    expect(problems).toEqual([
      {
        id: '@acme/noemata-bundle',
        reason: 'cannot provide reserved ID "core"',
      },
    ]);
    expect(integrations.some((entry) => entry.id === 'core')).toBe(false);
  });

  it('treats a package without an entry module as always available', async () => {
    await installPackage({ exports: undefined });
    const { integrations, problems } = await loadProjectIntegrations(projectDir, [PACKAGE]);
    expect(problems).toEqual([]);
    expect(integrations.find((integration) => integration.id === 'demo')?.definition).toEqual({});
  });
});
