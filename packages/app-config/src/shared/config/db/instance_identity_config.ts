import { ts } from '@noemata/tinyschema';
import { basicAuthSchema, type BasicAuth } from '@noemata/specs/model/auth/auth.ts';

/**
 * The credentials of the server's own database account, written as an
 * external variant (`{ basic: { username, password } }`) like the sign-in
 * request body. Only Basic credentials are supported: the ClickHouse database
 * rejects API keys, and a bearer token has no username.
 */
export type InstanceIdentityConfig = { basic: BasicAuth };

export const instanceIdentityConfigSchema = ts.exact<InstanceIdentityConfig>()(
  ts.robject({ basic: basicAuthSchema }),
);
