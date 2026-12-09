import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { DBEngine } from './db_engine.ts';
import type { QueryExecutionOptions, QueryOptions } from './query_options.ts';

/**
 * Wraps `engine` so each statement uses the driver's measurement settings
 * unless the statement supplies its own. These settings disable the database's
 * result and condition caches, allowing query telemetry to report scanned rows
 * and bytes.
 */
export function withMeasurementSettings(engine: DBEngine): DBEngine {
  const { dialect, measurementSettings } = engine;
  const measured = <T extends QueryExecutionOptions | undefined>(options: T): T => ({
    ...options,
    settings: {
      ...options?.settings,
      [dialect]: { ...measurementSettings, ...options?.settings?.[dialect] },
    },
  });
  const query = ((statement: QueryFragment, options: QueryOptions) =>
    engine.query(statement, measured(options))) as DBEngine['query'];
  return {
    ...engine,
    execute: (plan, options) => engine.execute(plan, measured(options)),
    query,
  };
}
