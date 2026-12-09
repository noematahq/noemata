import { describe, expect, it } from 'vitest';
import { assertResourceGrants } from './resource_grants.ts';
import { MissingResourceGrantsError } from './resource_install_errors.ts';
import type { ResourceSQL } from './resource_sql.ts';
import type { ResourceGrant } from './resource_steps.ts';

/** Returns a fake SQL client for a principal missing `denied`. */
function principal(denied: readonly string[]): { sql: ResourceSQL; checks: string[] } {
  const checks: string[] = [];
  const sql: ResourceSQL = {
    async query<T>(statement: string) {
      const match = /^CHECK GRANT (.+) ON (\S+)$/.exec(statement);
      if (match === null) {
        return [{ user: 'analyst' }] as T[];
      }
      checks.push(statement);
      const [, privileges, table] = match;
      const held = privileges!
        .split(', ')
        .every((privilege) => !denied.includes(`${privilege} ON ${table}`));
      return [{ result: held ? 1 : 0 }] as T[];
    },
    async command() {
      throw new Error('A grant check runs no command');
    },
  };
  return { sql, checks };
}

const GRANTS: ResourceGrant[] = [
  { privilege: 'ALTER ADD PROJECTION', table: 'otel.otel_logs' },
  { privilege: 'SELECT', table: 'otel.otel_logs' },
  { privilege: 'CREATE TABLE', table: 'otel.__nm_logs_rollup' },
  { privilege: 'SELECT', table: 'otel.otel_logs' },
  { privilege: 'INSERT', table: 'noemata_resource_ledger' },
  { privilege: 'SELECT', table: 'noemata_resource_ledger' },
];

describe('assertResourceGrants', () => {
  it('checks all privileges of a table in one statement', async () => {
    const { sql, checks } = principal([]);
    await assertResourceGrants(sql, GRANTS, new AbortController().signal);
    expect(checks.sort()).toEqual([
      'CHECK GRANT ALTER ADD PROJECTION, SELECT ON otel.otel_logs',
      'CHECK GRANT CREATE TABLE ON otel.__nm_logs_rollup',
      'CHECK GRANT INSERT, SELECT ON noemata_resource_ledger',
    ]);
  });

  it('reports missing privileges by table after a failed combined check', async () => {
    const { sql, checks } = principal([
      'ALTER ADD PROJECTION ON otel.otel_logs',
      'CREATE TABLE ON otel.__nm_logs_rollup',
    ]);
    const check = assertResourceGrants(sql, GRANTS, new AbortController().signal);
    await expect(check).rejects.toSatisfy(MissingResourceGrantsError.is);
    await expect(check).rejects.toThrow(
      'The ClickHouse user "analyst" cannot install the declared resources. Missing grants: CREATE TABLE on otel.__nm_logs_rollup; ALTER ADD PROJECTION on otel.otel_logs.',
    );
    expect(checks.sort()).toEqual([
      'CHECK GRANT ALTER ADD PROJECTION ON otel.otel_logs',
      'CHECK GRANT ALTER ADD PROJECTION, SELECT ON otel.otel_logs',
      'CHECK GRANT CREATE TABLE ON otel.__nm_logs_rollup',
      'CHECK GRANT CREATE TABLE ON otel.__nm_logs_rollup',
      'CHECK GRANT INSERT, SELECT ON noemata_resource_ledger',
      'CHECK GRANT SELECT ON otel.otel_logs',
    ]);
  });

  it('makes no checks when no privileges are required', async () => {
    const { sql, checks } = principal([]);
    await assertResourceGrants(sql, [], new AbortController().signal);
    expect(checks).toEqual([]);
  });
});
