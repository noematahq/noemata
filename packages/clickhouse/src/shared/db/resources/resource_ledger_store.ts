import {
  DEFAULT_FILE_STORE_AREAS,
  RESOURCE_LEDGER_AREA,
  areaScope,
} from '@noemata/cwd/file_store/areas';
import type { FileLayer } from '@noemata/cwd/file_layer';
import { WorkingDirectoryLayer } from '@noemata/cwd/file_layer/working_directory';
import type { WorkingDirectory } from '@noemata/cwd/working_directory';
import { FileNotFoundError, textContents, withHash } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import {
  applyLedgerChange,
  deserializeTableLedger,
  EMPTY_TABLE_LEDGER,
  ledgerPath,
  ledgerTableOf,
  qualifiedTable,
  serializeTableLedger,
  type LedgerChange,
  type TableLedger,
} from './resource_ledger.ts';

/** Reads deployment resource ledgers. */
export interface ResourceLedgerReader {
  /** Returns the ledger for each of `tables`, in order, or an empty ledger when no file exists. */
  read(tables: readonly string[], signal: AbortSignal): Promise<TableLedger[]>;
}

/** Reads and changes resource ledgers. Call `change` under the resource installation lock. */
export interface ResourceLedgerStore extends ResourceLedgerReader {
  /** Returns the physical tables with ledger files, qualified with their database. */
  tables(signal: AbortSignal): Promise<string[]>;
  /** Applies `changes` in order to the ledger of `table`, at `nowMs`. */
  change(
    table: string,
    changes: readonly LedgerChange[],
    nowMs: number,
    signal: AbortSignal,
  ): Promise<void>;
}

/** Empty ledger reader for hosts without a deployment. */
export const NO_RESOURCE_LEDGER: ResourceLedgerReader = {
  read: async (tables) => tables.map(() => EMPTY_TABLE_LEDGER),
};

/** Returns the layer that serves the `resource_ledger` area from `files`. */
export function resourceLedgerLayers(files: WorkingDirectory): FileLayer[] {
  return [
    new WorkingDirectoryLayer({
      id: RESOURCE_LEDGER_AREA.id,
      directory: files,
      scope: areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA),
    }),
  ];
}

/**
 * Creates a ledger store over area layers. A table's ledger file is named by
 * the table qualified with `database`, the connection's default database, so
 * `otel_logs` and `default.otel_logs` share one file. `signal` cancels
 * outstanding reads.
 */
export function fileResourceLedger(options: {
  layers: readonly FileLayer[];
  database: string;
  signal: AbortSignal;
}): ResourceLedgerStore {
  const { layers, database, signal } = options;
  const files = new LayeredWorkingDirectory({
    layers,
    scope: areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA),
    contents: null,
    // This layer has no change notifications; reads trigger refreshes.
    onRefreshError: () => {},
    signal,
  });
  const readFile = async (authored: string, readSignal: AbortSignal) => {
    const table = qualifiedTable(authored, database);
    try {
      const [file] = await files.contents.read(
        [{ path: ledgerPath(table), hash: null }],
        readSignal,
      );
      return file === undefined
        ? null
        : { hash: file.hash, ledger: deserializeTableLedger(table, textContents(file.contents)) };
    } catch (error) {
      if (FileNotFoundError.is(error)) {
        return null;
      }
      throw error;
    }
  };
  return {
    // The file reads of one call reach the layer as one read.
    async read(tables, readSignal) {
      const files = await Promise.all(tables.map((table) => readFile(table, readSignal)));
      return files.map((file) => file?.ledger ?? EMPTY_TABLE_LEDGER);
    },
    async tables(listSignal) {
      const { next } = await files.refresh(listSignal);
      return [...next.entries.keys()]
        .flatMap((path) => {
          const table = ledgerTableOf(path);
          return table === null ? [] : [table];
        })
        .sort();
    },
    async change(table, changes, nowMs, changeSignal) {
      const current = await readFile(table, changeSignal);
      const ledger = changes.reduce(
        (next, change) => applyLedgerChange(next, change, nowMs),
        current?.ledger ?? EMPTY_TABLE_LEDGER,
      );
      const path = ledgerPath(qualifiedTable(table, database));
      const empty = ledger.resources.length === 0;
      if (empty && current === null) {
        return;
      }
      const [result] = await files.mutate(
        [
          empty
            ? { delete: { path, condition: { ifMatch: current!.hash } } }
            : {
                write: withHash({
                  path,
                  contents: { string: serializeTableLedger(ledger) },
                  condition: current === null ? { ifAbsent: {} } : { ifMatch: current.hash },
                }),
              },
        ],
        changeSignal,
      );
      if (result !== undefined && 'error' in result) {
        throw result.error;
      }
    },
  };
}
