import { runFramesIntegrationTests } from '@noemata/frames/shared/testing/integration/frames_integration_test_suite.ts';
import { createClickHouseFramesDB } from './clickhouse_frames_db.ts';

/**
 * Runs the DB-agnostic Frames integration suite against an in-process chDB
 * ClickHouse engine, seeded with deterministic Mimesis telemetry. This file is
 * the concrete consumer: it injects the engine + ingestion; all test logic
 * lives in `@noemata/frames`.
 */
runFramesIntegrationTests({
  create: () => createClickHouseFramesDB({ engine: 'Memory' }),
  dbName: 'chDB',
});
