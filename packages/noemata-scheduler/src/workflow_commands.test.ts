import { describe, expect, it } from 'vitest';
import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import { ResourceInstallLockedError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createWorkflowCommandRunner } from './workflow_commands.ts';

describe('createWorkflowCommandRunner', () => {
  it('refuses a second resource/prune while the first holds the installation lock', async () => {
    const headRead = Promise.withResolvers<string | null>();
    let headReads = 0;
    // A prune reads the head first, under the lock. The other members are not reached.
    const history = {
      headID: () => {
        headReads += 1;
        return headRead.promise;
      },
    } as unknown as DeploymentHistory;
    const commands = createWorkflowCommandRunner({
      connection: { resources: {} } as unknown as ClickHouseConnection,
      coordinator: temporaryLocalCoordinator(),
      history,
      areaLayers: [],
      deployment: 'noemata',
      database: 'default',
      credentials: {} as unknown as CredentialClient,
      logger: SILENT_LOGGER,
    });
    /** Runs a prune and resolves with the error that ends it, or `null` when it completes. */
    const prune = () =>
      new Promise<unknown>((resolve) => {
        commands.run('resource/prune', {}, 'json').subscribe({
          error: resolve,
          complete: () => resolve(null),
        });
      });

    const first = prune();
    await expect.poll(() => headReads).toBe(1);
    const second = await prune();
    headRead.resolve(null);

    expect({
      headReads,
      first: DeploymentNotInitializedError.is(await first),
      second: ResourceInstallLockedError.is(second),
    }).toEqual({ headReads: 1, first: true, second: true });
  });
});
