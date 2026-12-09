import { openCredentialRecords } from '@noemata/deployment/secrets/open_credential_records.ts';
import { credentialStoreAccess } from '@noemata/deployment/secrets/open_credential_stores.ts';
import { coordinatorOf } from '@noemata/deployment/storage/coordinator_of.ts';
import {
  lazyCredentialClient,
  type CredentialClient,
} from '@noemata/secrets/shared/credential_client.ts';
import { createCredentialClient } from '@noemata/secrets/server/create_credential_client.ts';
import type { AuthenticatedAPIContext } from './auth/auth_context.ts';
import type { APIContext } from './context/api_context.ts';

/**
 * Returns a client for the credentials available to the server's workflows.
 * Shared records and stores use the requesting user's coordinator, so that
 * user's database grants and row policies determine which rows are visible
 * and writable. Environment sources read and write the server's secret
 * environment. Status checks do not need a credential key; writes to shared
 * credentials do.
 */
export function createServerCredentialClient(
  context: APIContext & AuthenticatedAPIContext,
): CredentialClient {
  return lazyCredentialClient(async () => {
    const { config, projectDir } = context;
    const coordinator = () => coordinatorOf(context.client.asCurrentUser);
    return createCredentialClient({
      records: await openCredentialRecords({ config, projectDir, coordinator }),
      stores: credentialStoreAccess({
        config,
        projectDir,
        withCoordinator: async (use) => use(await coordinator()),
        local: 'served',
      }),
      environment: context.secretEnvironment,
    });
  });
}
