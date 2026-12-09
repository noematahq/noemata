import type { InstanceIdentityConfig } from '@noemata/app-config/config/db/instance_identity_config.ts';

/** The database instance identity of a test's server config. */
export const TEST_INSTANCE_IDENTITY: InstanceIdentityConfig = {
  basic: { username: 'svc', password: 'svc-secret' },
};
