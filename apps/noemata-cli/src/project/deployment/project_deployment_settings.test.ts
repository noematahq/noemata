import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import {
  isProjectSettingsFileCurrent,
  projectSettings,
  writeProjectSettingsFile,
} from './project_deployment_settings.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-project-settings-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('projectSettings', () => {
  it('records the revision settings that installed integrations set', async () => {
    const installed = await projectSettings({
      dir,
      config: {
        db: { clickhouse: { external: { hosts: 'https://example.test:8443', cluster: false } } },
        collect: { schema: { noemata: { default_retention: '7d' } } },
        integrations: {
          installed: {
            clickhouse: { compatibility: '26.6', prometheus: false },
            hostmetrics: {},
          },
        },
      },
    });
    const unset = await projectSettings({
      dir,
      config: { integrations: { installed: { clickhouse: { prometheus: false } } } },
    });
    expect({ installed, unset }).toEqual({
      installed: {
        db: { clickhouse: { cluster: null } },
        collect: { schema: { owner: 'noemata', default_retention: '7d' } },
        integrations: { clickhouse: { compatibility: '26.6' } },
      },
      unset: {
        db: { clickhouse: { cluster: 'default' } },
        collect: { schema: { owner: 'noemata' } },
        integrations: {},
      },
    });
  });
});

describe('projectSettings of a package with an integration the project does not enable', () => {
  it('skips the integration, whose revision settings would fail its schema', async () => {
    const packageDir = join(dir, 'node_modules', '@acme', 'bundle');
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, 'package.json'),
      JSON.stringify({
        name: '@acme/bundle',
        version: '1.0.0',
        type: 'module',
        noemata: {
          compatibility: '*',
          integrations: {
            versioned: {
              name: 'Versioned',
              description: 'Records a required version',
              category: 'host',
              signals: [],
              settings: './settings.schema.json',
              revision_settings: ['version'],
            },
          },
        },
      }),
    );
    await writeFile(
      join(packageDir, 'settings.schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { version: { type: 'string' } },
        required: ['version'],
      }),
    );
    const settings = await projectSettings({
      dir,
      config: { integrations: { packages: { '@acme/bundle': {} }, installed: {} } },
    });
    expect(settings.integrations).toEqual({});
  });
});

describe('writeProjectSettingsFile', () => {
  it('writes the settings file when it is missing or stale, and leaves a current file untouched', async () => {
    const integrations = (await loadIntegrations()).filter(({ id }) => id === 'clickhouse');
    const projectWith = (compatibility: string) => ({
      dir,
      config: { integrations: { installed: { clickhouse: { compatibility } } } },
    });
    const file = join(dir, '.settings.json');
    const missing = await isProjectSettingsFileCurrent(projectWith('26.6'), integrations);
    const created = await writeProjectSettingsFile(projectWith('26.6'), integrations);
    const { mtimeMs } = await stat(file);
    const repeated = await writeProjectSettingsFile(projectWith('26.6'), integrations);
    const untouched = (await stat(file)).mtimeMs === mtimeMs;
    const stale = await isProjectSettingsFileCurrent(projectWith('26.8'), integrations);
    const updated = await writeProjectSettingsFile(projectWith('26.8'), integrations);
    expect({
      missing,
      created,
      repeated,
      untouched,
      stale,
      updated,
      current: await isProjectSettingsFileCurrent(projectWith('26.8'), integrations),
      contents: JSON.parse(await readFile(file, 'utf-8')) as unknown,
    }).toEqual({
      missing: false,
      created: true,
      repeated: false,
      untouched: true,
      stale: false,
      updated: true,
      current: true,
      contents: {
        db: { clickhouse: { cluster: 'default' } },
        collect: { schema: { owner: 'noemata' } },
        integrations: { clickhouse: { compatibility: '26.8' } },
      },
    });
  });
});
