import { createHash } from 'node:crypto';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { isQueryExpressionNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';

/** JSON with Arrow IPC bytes as decoded rows, query expressions as rendered SQL, and bigints tagged. */
function stableJSON(value: unknown): string {
  return JSON.stringify(value, (key, item: unknown) => {
    if (item instanceof Uint8Array) {
      return Table.fromArrowIPC(Uint8Array.from(item)).toRecords();
    }
    if ((key === 'expression' || key === 'predicate') && isQueryExpressionNode(item)) {
      return clickhouseDialect.render(item);
    }
    return typeof item === 'bigint' ? `${item}n` : item;
  });
}

/**
 * The SHA-256 digest of an occurrence outcome and its sorted request
 * fingerprints. A SQL worker and the main thread can encode equal tables with
 * different buffer layouts and deliver emitted records in a different order,
 * so tables enter as their rows and the records and metrics enter sorted.
 */
export function outcomeDigest(
  outcome: { records: readonly unknown[]; metrics: readonly unknown[] },
  requests: readonly string[],
): string {
  return createHash('sha256').update(outcomeText(outcome)).update(requests.join(',')).digest('hex');
}

/** The text of an occurrence outcome that {@link outcomeDigest} hashes before the request fingerprints. */
export function outcomeText(outcome: {
  records: readonly unknown[];
  metrics: readonly unknown[];
}): string {
  const sorted = (items: readonly unknown[]) => items.map(stableJSON).sort();
  return stableJSON({
    ...outcome,
    records: sorted(outcome.records),
    metrics: sorted(outcome.metrics),
  });
}
