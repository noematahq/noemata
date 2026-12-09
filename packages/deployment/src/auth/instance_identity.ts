import type { DBConfig } from '@noemata/app-config/config/db/db_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';

/**
 * The credentials of the server's own database account. Scheduled runs,
 * coordination, stored sessions, and the server's reads outside a request
 * connect with them.
 */
export function getInstanceIdentityAuth(db: DBConfig): BasicAuth {
  return db.clickhouse.instance_identity.basic;
}
