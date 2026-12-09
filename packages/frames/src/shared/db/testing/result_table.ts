import type { Table } from '@noemata/table/table.ts';
import { isInMemoryRefusal, type InMemoryRunResult } from '../in_memory_statement_program.ts';

/** The result table of an in-memory execution; throws on the executor's refusal. */
export function resultTable(result: InMemoryRunResult): Table {
  if (isInMemoryRefusal(result)) {
    throw new Error(
      `Expected a result table, got the refusal ${result.refused.keyword}: ${result.refused.reason}`,
    );
  }
  return result;
}
