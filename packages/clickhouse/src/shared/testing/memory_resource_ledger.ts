import {
  applyLedgerChange,
  EMPTY_TABLE_LEDGER,
  type TableLedger,
} from '../db/resources/resource_ledger.ts';
import type { ResourceLedgerStore } from '../db/resources/resource_ledger_store.ts';

/** Creates an in-memory ledger store with inspectable and seedable ledgers. */
export function memoryResourceLedger(
  seed: ReadonlyMap<string, TableLedger> = new Map(),
): ResourceLedgerStore & { ledgers: Map<string, TableLedger> } {
  const ledgers = new Map(seed);
  return {
    ledgers,
    read: async (tables) => tables.map((table) => ledgers.get(table) ?? EMPTY_TABLE_LEDGER),
    tables: async () => [...ledgers.keys()].sort(),
    change: async (table, changes, nowMs) => {
      const ledger = changes.reduce(
        (next, change) => applyLedgerChange(next, change, nowMs),
        ledgers.get(table) ?? EMPTY_TABLE_LEDGER,
      );
      if (ledger.resources.length === 0) {
        ledgers.delete(table);
      } else {
        ledgers.set(table, ledger);
      }
    },
  };
}
