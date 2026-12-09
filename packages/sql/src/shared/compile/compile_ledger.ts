import type { QueryDialect } from '../query_dialect.ts';
import type { QueryNode } from '../query_node.ts';

/** One compile, as {@link setCompileLedger}'s sink receives it. */
export interface CompileLedgerEntry {
  /** The structural key of the compile input. */
  readonly input: string;
  /** The structural key of the compiled tree. */
  readonly output: string;
  /** The compiled tree's SQL, or the message of the error rendering it threw. */
  readonly sql: string;
}

/** The sink {@link recordCompile} writes to; `null` while no ledger is set. */
let sink: ((entry: CompileLedgerEntry) => void) | null = null;

/**
 * Sends every later `compileQuery` result to `ledger`, or stops recording
 * when `ledger` is `null`. Test runs set it to compare compiled trees and
 * SQL across revisions.
 */
export function setCompileLedger(ledger: ((entry: CompileLedgerEntry) => void) | null): void {
  sink = ledger;
}

/** Records a compile of `input` to `output` while a ledger is set. */
export function recordCompile(input: QueryNode, output: QueryNode, dialect: QueryDialect): void {
  if (sink === null) {
    return;
  }
  let sql: string;
  try {
    sql = dialect.context.renderer.render(output).sql;
  } catch (error) {
    sql = `error: ${error instanceof Error ? error.message : String(error)}`;
  }
  sink({ input: input.structuralKey, output: output.structuralKey, sql });
}
