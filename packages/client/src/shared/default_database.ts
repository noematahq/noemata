import {
  DEFAULT_DB_DATABASE,
  type DBConnectionConfig,
} from '@noemata/app-config/config/db/db_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';

/** Returns the configured telemetry database, or the default database. */
export function defaultDatabaseOf(db: DBConnectionConfig): string {
  return fromExternalVariant(db).value.default_database ?? DEFAULT_DB_DATABASE;
}
