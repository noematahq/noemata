import { deserializeTableLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import type { ResourceLedgerReader } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';

/** Reads the deployment's resource ledger through the server API, one request per read. */
export function httpResourceLedger(client: APIClient): ResourceLedgerReader {
  return {
    async read(tables, signal) {
      const { data } = await client.post('/internal/deployment/resource_ledger', {
        json: { tables: [...tables] },
        signal,
      });
      return tables.map((table, index) => deserializeTableLedger(table, data.ledgers[index]!));
    },
  };
}
