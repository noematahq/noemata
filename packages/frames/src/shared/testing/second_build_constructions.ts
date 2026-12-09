import {
  disableNodeAccounting,
  enableNodeAccounting,
  type NodeAccounting,
} from '@noemata/sql/node_accounting.ts';

/**
 * The query node constructions of the second of two calls of `build`, one
 * line per node kind and construction path. `build` receives the call's
 * index, from which it derives the run values that differ between the calls.
 */
export function secondBuildConstructions(build: (run: number) => unknown): string[] {
  build(0);
  const accounting = enableNodeAccounting();
  try {
    build(1);
    return reportLines(accounting);
  } finally {
    disableNodeAccounting();
  }
}

/** Records constructions from the second of two asynchronous runs. */
export async function secondRunConstructions(
  run: (index: number) => Promise<unknown>,
): Promise<string[]> {
  await run(0);
  const accounting = enableNodeAccounting();
  try {
    await run(1);
    return reportLines(accounting);
  } finally {
    disableNodeAccounting();
  }
}

function reportLines(accounting: NodeAccounting): string[] {
  return accounting
    .report()
    .totals.map(
      (row) =>
        `${row.kind} ${row.path} constructions=${row.constructions} distinct=${row.distinct}`,
    );
}
