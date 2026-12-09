import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { withAbort } from '@noemata/std/abort.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import type { checkDeploymentAtStartup } from './storage/assert_deployment_servable.ts';
import { createDeploymentRuntime, type DeploymentRuntime } from './deployment_runtime.ts';

const { check, startUpdates, settled } = vi.hoisted(() => ({
  check: vi.fn<typeof checkDeploymentAtStartup>(),
  startUpdates: vi.fn(),
  settled: vi.fn(async () => {}),
}));
vi.mock('./storage/assert_deployment_servable.ts', () => ({ checkDeploymentAtStartup: check }));
vi.mock('./storage/disk_updates.ts', () => ({ startDiskUpdates: startUpdates }));

describe('deployment resource lifetime', () => {
  let deployment: DeploymentRuntime;
  let owner: AbortController;

  beforeEach(async () => {
    vi.clearAllMocks();
    check.mockResolvedValue(undefined);
    settled.mockResolvedValue(undefined);
    startUpdates.mockResolvedValue({ settled });
    owner = new AbortController();
    deployment = await createDeploymentRuntime({
      config: {
        ...testAppSingleTenantConfig,
        db: {
          clickhouse: {
            hosts: 'http://127.0.0.1:8123',
            instance_identity: TEST_INSTANCE_IDENTITY,
          },
        },
        instance_id: 'runtime-test',
      },
      projectDir: process.cwd(),
      logger: SILENT_LOGGER,
      signal: owner.signal,
    });
  });

  afterEach(async () => {
    owner.abort();
    vi.restoreAllMocks();
    await deployment.dispose().catch(() => {});
  });

  it('shares startup and disposal between concurrent component callers', async () => {
    const closeChannels = vi.spyOn(deployment.channels, 'close');
    const closeWatchers = vi.spyOn(deployment.watcherPool, 'dispose');
    await Promise.all([deployment.start(), deployment.start()]);
    expect({
      checks: check.mock.calls.length,
      updates: startUpdates.mock.calls.length,
      aborted: deployment.signal.aborted,
    }).toEqual({ checks: 1, updates: 1, aborted: false });
    await Promise.all([deployment.dispose(), deployment.dispose()]);
    expect({
      settled: settled.mock.calls.length,
      channels: closeChannels.mock.calls.length,
      watchers: closeWatchers.mock.calls.length,
      aborted: deployment.signal.aborted,
    }).toEqual({ settled: 1, channels: 1, watchers: 1, aborted: true });
  });

  it('aborts and waits for startup before closing shared resources', async () => {
    const pending = Promise.withResolvers<void>();
    check.mockReturnValueOnce(pending.promise);
    const closeChannels = vi.spyOn(deployment.channels, 'close');
    const starting = deployment.start();
    const disposing = deployment.dispose();
    expect({
      aborted: deployment.signal.aborted,
      channels: closeChannels.mock.calls.length,
    }).toEqual({ aborted: true, channels: 0 });
    pending.resolve();
    await expect(starting).rejects.toMatchObject({ name: 'AbortError' });
    await disposing;
    expect({
      updates: startUpdates.mock.calls.length,
      channels: closeChannels.mock.calls.length,
    }).toEqual({ updates: 0, channels: 1 });
  });

  it('waits for pending writes before closing shared resources', async () => {
    const pending = Promise.withResolvers<void>();
    settled.mockReturnValueOnce(pending.promise);
    const closeChannels = vi.spyOn(deployment.channels, 'close');
    await deployment.start();
    const disposing = deployment.dispose();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    expect(closeChannels).not.toHaveBeenCalled();
    pending.resolve();
    await disposing;
    expect(closeChannels).toHaveBeenCalledOnce();
  });

  it.each(['check', 'disk updates'])(
    'cancels pending %s on owner shutdown without closing shared resources',
    async (stage) => {
      const pending = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const wait = ({ signal }: { signal: AbortSignal }) => {
        entered.resolve();
        return withAbort(pending.promise, signal);
      };
      if (stage === 'check') {
        check.mockImplementationOnce(wait);
      } else {
        startUpdates.mockImplementationOnce(wait);
      }
      const closeChannels = vi.spyOn(deployment.channels, 'close');
      const closeWatchers = vi.spyOn(deployment.watcherPool, 'dispose');
      const starting = deployment.start();
      const failed = expect(starting).rejects.toMatchObject({ name: 'AbortError' });
      await entered.promise;
      owner.abort();
      await failed;
      expect({
        sharedAborted: deployment.signal.aborted,
        channels: closeChannels.mock.calls.length,
        watchers: closeWatchers.mock.calls.length,
      }).toEqual({ sharedAborted: false, channels: 0, watchers: 0 });
      await deployment.dispose();
      expect({
        sharedAborted: deployment.signal.aborted,
        channels: closeChannels.mock.calls.length,
        watchers: closeWatchers.mock.calls.length,
      }).toEqual({ sharedAborted: true, channels: 1, watchers: 1 });
    },
  );

  it('closes watchers and channels even when pending writes fail', async () => {
    const failure = new Error('pending write failed');
    settled.mockRejectedValueOnce(failure);
    const closeChannels = vi.spyOn(deployment.channels, 'close');
    const closeWatchers = vi.spyOn(deployment.watcherPool, 'dispose');
    await deployment.start();
    await expect(deployment.dispose()).rejects.toMatchObject({ errors: [failure] });
    expect({
      channels: closeChannels.mock.calls.length,
      watchers: closeWatchers.mock.calls.length,
    }).toEqual({ channels: 1, watchers: 1 });
  });
});
