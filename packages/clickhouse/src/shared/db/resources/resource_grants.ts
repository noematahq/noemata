import { quoteTable } from './resource_ledger.ts';
import { MissingResourceGrantsError } from './resource_install_errors.ts';
import type { ResourceSQL } from './resource_sql.ts';
import type { ResourceGrant, ResourcePrivilege } from './resource_steps.ts';

/** Checks `grants` and throws {@link MissingResourceGrantsError} for missing privileges. */
export async function assertResourceGrants(
  sql: ResourceSQL,
  grants: readonly ResourceGrant[],
  signal: AbortSignal,
): Promise<void> {
  const check = async (table: string, privileges: readonly ResourcePrivilege[]) => {
    const [row] = await sql.query<{ result: number | string }>(
      `CHECK GRANT ${privileges.join(', ')} ON ${quoteTable(table)}`,
      {},
      signal,
    );
    return Number(row?.result) === 1;
  };
  const checked = await Promise.all(
    [...privilegesByTable(grants)].map(
      async ([table, privileges]): Promise<[string, ResourcePrivilege[]]> => {
        if (await check(table, privileges)) {
          return [table, []];
        }
        const held = await Promise.all(privileges.map((privilege) => check(table, [privilege])));
        return [table, privileges.filter((_, i) => !held[i])];
      },
    ),
  );
  const missing = new Map(checked.filter(([, privileges]) => privileges.length > 0));
  if (missing.size > 0) {
    const [identity] = await sql.query<{ user: string }>(
      'SELECT currentUser() AS user',
      {},
      signal,
    );
    throw new MissingResourceGrantsError(identity!.user, missing);
  }
}

/** Returns sorted unique privileges grouped by table. */
function privilegesByTable(
  grants: readonly ResourceGrant[],
): Map<string, readonly ResourcePrivilege[]> {
  const byTable = new Map<string, Set<ResourcePrivilege>>();
  for (const { table, privilege } of grants) {
    byTable.set(table, (byTable.get(table) ?? new Set()).add(privilege));
  }
  return new Map(
    [...byTable]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([table, privileges]) => [table, [...privileges].sort()]),
  );
}
