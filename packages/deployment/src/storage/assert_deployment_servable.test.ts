import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import {
  deploymentSettingsFile,
  type DeploymentDBSettings,
  type DeploymentSettings,
} from '@noemata/cwd/deployment/settings';
import type { File } from '@noemata/cwd/file_system';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER, type Logger } from '@noemata/telemetry/logger';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { createDBChannels } from '../client/create_db_channels.ts';
import {
  assertDeploymentServable,
  checkDeploymentAtStartup,
  readDeploymentReadiness,
  warnOnSettingsMismatch,
} from './assert_deployment_servable.ts';
import { openServableDeployment, type ServableDeployment } from './open_deployment.ts';
import { FileStoreSchemaNotCurrentError } from './storage_errors.ts';
import { initializeLocalDeployment } from './testing/initialize_local_deployment.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

let root: string;
let deployment: ServableDeployment;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'noemata-servable-'));
  deployment = await openServableDeployment(
    { local: {} },
    {
      deployment: 'noemata',
      projectDir: join(root, 'workspace'),
      areas: DEFAULT_FILE_STORE_AREAS,
      coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
      openFileStore: () => {
        throw new Error('a disk deployment opens no file store');
      },
      signal,
    },
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('assertDeploymentServable', () => {
  it('refuses a deployment without a revision and accepts it once generation 0 is published', async () => {
    await expect(assertDeploymentServable(deployment, signal)).rejects.toSatisfy(
      DeploymentNotInitializedError.is,
    );
    await deployment.history.publish(
      new DeploymentPlan({
        base: await deployment.history.snapshot(signal),
        content: [withHash({ path: 'page.json', contents: { string: '{}' } })],
        author: { name: 'operator' },
        message: 'Initial revision',
        noemataVersion: '0.0.0-test',
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      signal,
    );
    await expect(assertDeploymentServable(deployment, signal)).resolves.toBeUndefined();
  });

  it('refuses a store whose schema is not this binary’s, naming the command to run', async () => {
    const uninitialized = { ...deployment, schemaStatus: async () => ({ missing: {} }) };
    await expect(assertDeploymentServable(uninitialized, signal)).rejects.toSatisfy(
      (error: unknown) =>
        FileStoreSchemaNotCurrentError.is(error) && error.message.includes('noemata config'),
    );
    const outdated = { ...deployment, schemaStatus: async () => ({ outdated: { applied: 9 } }) };
    await expect(assertDeploymentServable(outdated, signal)).rejects.toSatisfy(
      (error: unknown) =>
        FileStoreSchemaNotCurrentError.is(error) && error.message.includes('upgrade this instance'),
    );
  });
});

describe('readDeploymentReadiness', () => {
  it('lists every step of an initialization, and throws for a schema it cannot resolve', async () => {
    const stale = { stale: { applied: { version: 1, fingerprint: 'a' } } };
    const missingTable = new CoordinationNotInitializedError('default.noemata_coordination');
    const history = {
      headID: async () => {
        throw missingTable;
      },
    } as unknown as DeploymentHistory;
    expect({
      disk: await readDeploymentReadiness(deployment, signal),
      staleSchema: await readDeploymentReadiness(
        { ...deployment, schemaStatus: async () => stale },
        signal,
      ),
      noCoordination: await readDeploymentReadiness({ history, schemaStatus: null }, signal),
    }).toEqual({
      disk: { pending: { steps: [{ revision: {} }] } },
      staleSchema: { pending: { steps: [{ schema: stale }, { revision: {} }] } },
      noCoordination: { pending: { steps: [{ coordination: { error: missingTable } }] } },
    });
    await expect(
      readDeploymentReadiness(
        { ...deployment, schemaStatus: async () => ({ outdated: { applied: 9 } }) },
        signal,
      ),
    ).rejects.toSatisfy(FileStoreSchemaNotCurrentError.is);
  });
});

function settingsOf(
  cluster: string | null,
  integrations: DeploymentSettings['integrations'] = {},
): DeploymentSettings {
  return {
    db: { clickhouse: { cluster } },
    collect: { schema: { owner: 'noemata' } },
    integrations,
  };
}

/** A logger that records warnings. */
function recordingLogger(warnings: string[]): Logger {
  return { ...SILENT_LOGGER, warn: (message: unknown) => warnings.push(String(message)) };
}

async function publish(content: File[]): Promise<string> {
  const published = await deployment.history.publish(
    new DeploymentPlan({
      base: await deployment.history.snapshot(signal),
      content,
      author: { name: 'operator' },
      message: 'Revision',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    }),
    signal,
  );
  return published.id;
}

/** The warnings `warnOnSettingsMismatch` logs for `expected`, with the head's revision id replaced. */
async function settingsWarnings(
  expected: DeploymentDBSettings,
  revision: string,
  diskDrafts = false,
): Promise<string[]> {
  const warnings: string[] = [];
  await warnOnSettingsMismatch(
    deployment.history,
    expected,
    diskDrafts,
    recordingLogger(warnings),
    signal,
  );
  return warnings.map((warning) => warning.replace(revision, '<revision>'));
}

describe('warnOnSettingsMismatch', () => {
  it('warns when the head revision’s database settings differ or are missing', async () => {
    const withoutSettings = await publish([
      withHash({ path: 'page.json', contents: { string: '{}' } }),
    ]);
    const missing = await settingsWarnings(settingsOf('default').db, withoutSettings);
    const missingOnDisk = await settingsWarnings(settingsOf('default').db, withoutSettings, true);
    const withSettings = await publish([
      deploymentSettingsFile(settingsOf('default', { clickhouse: { compatibility: '26.6' } })),
    ]);
    expect({
      missing,
      missingOnDisk,
      matching: await settingsWarnings(settingsOf('default').db, withSettings),
      differing: await settingsWarnings(settingsOf(null).db, withSettings),
      differingOnDisk: await settingsWarnings(settingsOf(null).db, withSettings, true),
    }).toEqual({
      missing: [
        "Revision <revision> has no settings file. Pages, API requests, and scheduled workflows use this server's database settings. Publish with this server's config (`noemata publish`) to record them.",
      ],
      missingOnDisk: [
        "Revision <revision> has no settings file. Pages and API requests read `.settings.json` in the project directory, and scheduled workflows use this server's database settings. Publish with this server's config (`noemata publish`) to record them.",
      ],
      matching: [],
      differing: [
        "The settings of revision <revision> differ from this server's config: `db.clickhouse.cluster` is \"default\" in the revision and null in this server's config. Pages, API requests, and scheduled workflows read the revision's settings. Publish with this server's config (`noemata publish`) to record its settings.",
      ],
      differingOnDisk: [
        "The settings of revision <revision> differ from this server's config: `db.clickhouse.cluster` is \"default\" in the revision and null in this server's config. Pages and API requests read `.settings.json` in the project directory, and scheduled workflows read the revision's settings. Publish with this server's config (`noemata publish`) to record its settings.",
      ],
    });
  });

  it('does not warn about a revision whose settings file has no collect section', async () => {
    const revision = await publish([
      withHash({
        path: '.settings.json',
        contents: {
          string: JSON.stringify({ db: { clickhouse: { cluster: 'default' } }, integrations: {} }),
        },
      }),
    ]);
    expect(await settingsWarnings(settingsOf('default').db, revision)).toEqual([]);
  });
});

describe('checkDeploymentAtStartup', () => {
  it('checks a disk deployment without connecting to the database', async () => {
    const logger = new ServerLoggerProvider({ level: 'error' }).get();
    const projectDir = join(root, 'project');
    const config: SingleTenantAppConfig = {
      ...testAppSingleTenantConfig,
      // The check never connects to this host. A disk deployment has no file store.
      db: {
        clickhouse: {
          hosts: 'http://127.0.0.1:1',
          instance_identity: TEST_INSTANCE_IDENTITY,
        },
      },
      coordination: { local: { path: join(root, 'coordination') } },
    };
    const channels = createDBChannels({ config, logger });
    try {
      const warnings: string[] = [];
      const check = (checked: SingleTenantAppConfig) =>
        checkDeploymentAtStartup({
          config: checked,
          projectDir,
          channels,
          logger: recordingLogger(warnings),
          signal,
        });
      await expect(check(config)).rejects.toSatisfy(DeploymentNotInitializedError.is);
      await initializeLocalDeployment({ config, projectDir, logger, signal });
      await check(config);
      const matched = warnings.length;
      await check({ ...config, db: { clickhouse: { ...config.db.clickhouse, cluster: false } } });
      expect({ matched, mismatched: warnings.length }).toEqual({ matched: 0, mismatched: 1 });
    } finally {
      await channels.close();
    }
  });
});
