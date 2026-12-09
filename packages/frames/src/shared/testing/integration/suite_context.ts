import type { DBEngine } from '../../db/db_engine.ts';
import type { IntegrationDataset, TelemetryConventions } from './frames_integration_context.ts';

/**
 * The slice of the database each sub-suite needs: the shared engine, the
 * database's storage conventions, and a factory for isolated datasets. Passed
 * lazily (`() => SuiteContext`) so it is read inside `it`, after the top-level
 * `beforeAll` created the database.
 */
export interface SuiteContext {
  readonly engine: DBEngine;
  readonly conventions: TelemetryConventions;
  createDataset(): Promise<IntegrationDataset>;
}

export type GetSuiteContext = () => SuiteContext;
