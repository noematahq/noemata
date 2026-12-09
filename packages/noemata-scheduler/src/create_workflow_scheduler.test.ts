import { describe, expect, it } from 'vitest';
import type { DBChannel, DBChannels, DBConnection } from '@noemata/client/types.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { UnsupportedWorkflowSelectionError } from '@noemata/app-config/config/app/workflow_selection_errors.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createPathMatcher } from '@noemata/cwd/file_system';
import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { createWorkflowScheduler } from './create_workflow_scheduler.ts';

/** A channel whose connections are unsupported; the factory stops after the identity guard. */
const channel: DBChannel = {
  address: 'http://127.0.0.1:9',
  as: () => ({}) as DBConnection,
  ping: async () => ({ success: true }),
  close: async () => {},
};
const channels: DBChannels = {
  for: async () => channel,
  close: async () => {},
};

function capturingLogger() {
  const infos: string[] = [];
  const logger: Logger = {
    ...SILENT_LOGGER,
    info: (...args: unknown[]) => {
      infos.push(String(args.at(-1)));
    },
    child: () => logger,
  };
  return { logger, infos };
}

function config(): SingleTenantAppConfig {
  return {
    ...testAppSingleTenantConfig,
    workflows: { enabled: true },
    db: {
      clickhouse: {
        hosts: 'http://127.0.0.1:9',
        instance_identity: TEST_INSTANCE_IDENTITY,
      },
    },
  };
}

describe('createWorkflowScheduler enabled guard', () => {
  it.each([undefined, false])('stays off when enabled is %s', async (enabled) => {
    const { logger, infos } = capturingLogger();
    const scheduler = await createWorkflowScheduler({
      channels,
      config: {
        ...config(),
        workflows: enabled === undefined ? {} : { enabled },
      },
      logger,
      projectDir: '/ws',
      watcherPool: new WatcherPool(),
      secretEnvironment: null,
      agentSessions: unavailableAgentSessionService,
      resourceAttributes: null,
    });
    expect({ scheduler, infos }).toEqual({
      scheduler: null,
      infos: ['Workflow scheduling disabled: workflows.enabled is not true'],
    });
  });
});

it('refuses unsupported remote workflow selection at scheduler construction', async () => {
  await expect(
    createWorkflowScheduler({
      channels,
      config: {
        ...config(),
        fs: { remote: {} },
        workflows: { enabled: true, selection: 'all' },
      },
      logger: SILENT_LOGGER,
      projectDir: '/ws',
      watcherPool: new WatcherPool(),
      secretEnvironment: null,
      agentSessions: unavailableAgentSessionService,
      resourceAttributes: null,
    }),
  ).rejects.toBeInstanceOf(UnsupportedWorkflowSelectionError);
});

it('passes the configuration guards under every authentication, because the instance identity runs the scheduler', async () => {
  // The stub channel stops the factory at the gate after the guards, which is
  // the message that proves they passed.
  const { logger, infos } = capturingLogger();
  const scheduler = await createWorkflowScheduler({
    channels,
    config: config(),
    logger,
    projectDir: '/ws',
    watcherPool: new WatcherPool(),
    secretEnvironment: null,
    agentSessions: unavailableAgentSessionService,
    resourceAttributes: null,
  });
  expect({ scheduler, infos }).toEqual({
    scheduler: null,
    infos: ['Workflow scheduling disabled: expected a ClickHouse connection'],
  });
});

it('lists definitions and overlays without listing colocated workflow history', () => {
  const matches = createPathMatcher(FRAME_STORE_SCOPE);
  const paths = [
    '@frames/index.frame.json',
    '@frames/payments/checks.workflows.json',
    '@frames/payments/checks.workflows.overrides.json',
    '@frames/payments/workflows.templates.json',
    '@frames/.shared/workflows/index.frame.json/errors/state.json',
    '@frames/payments/.shared/workflows/checks.workflows.json/errors/runs/run-1/meta.json',
    '@frames/payments/.shared/workflows/checks.workflows.json/errors/runs/run-1/steps/0000.arrow',
    '@frames/payments/.shared/workflows/checks.workflows.json/errors/schedule.json',
    '@frames/payments/.shared/workflows/controls/control-1.json',
  ];
  expect(paths.filter(matches)).toEqual([
    '@frames/index.frame.json',
    '@frames/payments/checks.workflows.json',
    '@frames/payments/checks.workflows.overrides.json',
    '@frames/payments/workflows.templates.json',
  ]);
});
