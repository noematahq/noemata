import { expect, it } from 'vitest';
import { RuntimeConfigError } from '../runtime_config_errors.ts';
import { assertSchemaOwnerDatabase, type ProjectCollectConfig } from './collect_config.ts';

/** Returns the schema-owner database error for `telemetry`, or `null` when accepted. */
function refusal(collect: ProjectCollectConfig): string | null {
  try {
    assertSchemaOwnerDatabase(collect, 'telemetry');
    return null;
  } catch (error) {
    if (!RuntimeConfigError.is(error)) {
      throw error;
    }
    return error.message;
  }
}

it('refuses a collector database other than the default database only when Noemata owns the schema', () => {
  const elsewhere = { binary: { database: 'telemetry_local' } };
  expect({
    no_collector: refusal({}),
    default_database: refusal({ collector: { binary: {} } }),
    same_database: refusal({ collector: { binary: { database: 'telemetry' } } }),
    external: refusal({ collector: { external: { hosts: 'http://collector:4318' } } }),
    collector_owner: refusal({ collector: elsewhere, schema: { collector: {} } }),
    noemata_owner: refusal({ collector: elsewhere, schema: { noemata: {} } }),
    unset_owner: refusal({ collector: elsewhere }),
  }).toEqual({
    no_collector: null,
    default_database: null,
    same_database: null,
    external: null,
    collector_owner: null,
    noemata_owner:
      'collect.collector.binary.database: The collector exports into "telemetry_local", and a deployment that owns the collector\'s tables creates them in "telemetry". Remove `database`, or set `collect.schema` to `{ "collector": {} }`.',
    unset_owner:
      'collect.collector.binary.database: The collector exports into "telemetry_local", and a deployment that owns the collector\'s tables creates them in "telemetry". Remove `database`, or set `collect.schema` to `{ "collector": {} }`.',
  });
});
