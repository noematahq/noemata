import { describe, expect, it } from 'vitest';
import {
  DEPLOYMENT_SETTINGS_PATH,
  type DeploymentSettings,
} from '@noemata/cwd/deployment/settings';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { hostViewInstance } from '../testing/workflow_instance.ts';

/** Flushes enough macrotasks for the store to process a file change. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const settingsOf = (cluster: string | null): DeploymentSettings => ({
  db: { clickhouse: { cluster } },
  collect: { schema: { owner: 'noemata' } },
  integrations: {},
});

/** The text of a settings file that records `cluster`. */
const settingsFile = (cluster: string | null) => JSON.stringify(settingsOf(cluster));

const WORKFLOWS = '@frames/system/checks.workflows.json';

async function fixture() {
  return createFrameFixture({
    '@frames/system/index.frame.json': {
      view: { tables: { parts: { table: { from: 'system.parts' } } } },
    } satisfies FrameDefinition,
    [WORKFLOWS]: { workflows: {} } satisfies WorkflowsFileDefinition,
  });
}

describe('deployment settings', () => {
  it('binds the settings file of the store’s files into every parameterized view, and null without one', async () => {
    const files = await fixture();
    const store = files.store({});
    const missing = {
      store: await store.deploymentSettings(),
      route: (await store.getRouteInvocation('system')).parameterized.settings,
    };
    await files.write(DEPLOYMENT_SETTINGS_PATH, settingsFile('replicas'));
    await flush();
    const workflow = await hostViewInstance(store, WORKFLOWS);
    expect({
      missing,
      route: (await store.getRouteInvocation('system')).parameterized.settings,
      resources: (await store.resolveResourceInvocation('system')).parameterized.settings,
      workflow: workflow?.invocation.parameterized.settings,
    }).toEqual({
      missing: { store: null, route: null },
      route: settingsOf('replicas'),
      resources: settingsOf('replicas'),
      workflow: settingsOf('replicas'),
    });
  });

  it('bumps the revision of a resolved route when the settings file changes', async () => {
    const files = await fixture();
    await files.write(DEPLOYMENT_SETTINGS_PATH, settingsFile('default'));
    const store = files.store({});
    await store.resolveView('system');
    const before = store.getRouteRevision('system');
    await files.write(DEPLOYMENT_SETTINGS_PATH, settingsFile(null));
    await flush();
    expect({
      bumped: store.getRouteRevision('system') > before,
      settings: (await store.getRouteInvocation('system')).parameterized.settings,
    }).toEqual({ bumped: true, settings: settingsOf(null) });
  });
});
