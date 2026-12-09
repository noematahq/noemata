import {
  IN_MEMORY_ROUTES,
  STATEMENT_SOURCES,
  type BySource,
  type EngineCounts,
  type PlanningDifferences,
} from '@noemata/sql/engine/engine_accounting.ts';
import { markdownTable } from './fleet/result.ts';

/** One report column, with phase counts divided by `per`. */
export interface EngineColumn {
  label: string;
  counts: EngineCounts;
  per: number;
}

const total = (counts: BySource) => STATEMENT_SOURCES.reduce((sum, key) => sum + counts[key], 0);

/**
 * Formats in-memory statement counts as Markdown tables, with one column per
 * entry in `columns` and source-specific rows where counts are nonzero. The
 * final column also lists run-built statements that executed in memory.
 */
export function formatEngineCounts(columns: readonly EngineColumn[]): string {
  const rows: string[][] = [];
  const row = (label: string, pick: (counts: EngineCounts) => number) => {
    rows.push([
      label,
      ...columns.map(({ counts, per }) => {
        const value = pick(counts) / per;
        return Number.isInteger(value) ? String(value) : value.toFixed(2);
      }),
    ]);
  };
  const sourced = (label: string, pick: (counts: EngineCounts) => BySource) => {
    row(label, (counts) => total(pick(counts)));
    for (const source of STATEMENT_SOURCES) {
      if (columns.some(({ counts }) => pick(counts)[source] > 0)) {
        row(`${label}, ${source}`, (counts) => pick(counts)[source]);
      }
    }
  };
  sourced('statement compiles', (counts) => counts.compiles);
  for (const route of IN_MEMORY_ROUTES) {
    sourced(`tryInMemoryQuery ${route}`, (counts) => counts.routes[route]);
  }
  sourced('compositions, first of a plan', (counts) => counts.compositions.first);
  sourced('compositions after a close', (counts) => counts.compositions.again);
  sourced('plannings', (counts) => counts.plannings.bySource);
  row('plannings refused', (counts) => counts.plannings.refused);
  row('plannings with a key seen before', (counts) => counts.plannings.repeatedKey);
  for (const key of [
    'none',
    'valueTypes',
    'presence',
    'schemas',
    'schemasAfterReset',
    'schemasNewObject',
    'schemasOtherFields',
    'settings',
  ] as const satisfies readonly (keyof PlanningDifferences)[]) {
    row(`key seen before, differs in ${key}`, (counts) => counts.plannings.differences[key]);
  }
  row('schema intern table resets', (counts) => counts.plannings.schemaResets);
  sourced('SQL prints', (counts) => counts.prints.bySource);
  row('printed plans without a database request', (counts) => counts.prints.neverToDatabase);
  sourced('database requests', (counts) => counts.databaseRequests);
  row('tables walks (referencedTables)', (counts) => counts.tablesWalks);
  row('fragment programs found', (counts) => counts.fragmentPrograms.found);
  row('fragment programs planned', (counts) => counts.fragmentPrograms.planned);
  row('kept statement plannings', (counts) => counts.keptPlans.plannings);
  row('kept statement plannings used', (counts) => counts.keptPlans.planningUses);
  row('specialized plans cached', (counts) => counts.keptPlans.cachedPlans);
  row('specialized plan cache hits', (counts) => counts.keptPlans.cachedPlanHits);
  row('kept fragments composed', (counts) => counts.keptFragments.composed);
  for (const kind of ['placeholders', 'readTables'] as const) {
    const label = kind === 'placeholders' ? 'free placeholders' : 'read tables';
    const list = (counts: EngineCounts) => counts.keptFragments[kind];
    row(`kept fragments with ${label}`, (counts) => list(counts).nonEmpty);
    row(`kept ${label} entries`, (counts) => list(counts).entries);
    row(`kept ${label} reads by a kept composition`, (counts) => list(counts).readsByKept);
    row(`kept ${label} reads by a statement`, (counts) => list(counts).readsByStatement);
    row(
      `kept fragments whose ${label} no statement read (so far)`,
      (counts) => list(counts).neverReadByStatement,
    );
  }
  const totals = ['distinct statement keys (total)', 'engines (total)'].map((label, index) => [
    label,
    ...columns.map(({ counts }) =>
      String(index === 0 ? counts.plannings.distinctKeys : counts.plannings.engines),
    ),
  ]);
  const last = columns.at(-1);
  const statements =
    last === undefined || last.counts.runBuilt.length === 0
      ? ''
      : `\n\nNot prepared and run in memory, executions ${last.label}:\n\n${markdownTable(
          ['source', 'executions', 'SQL'],
          last.counts.runBuilt.map((statement) => [
            statement.source,
            (statement.executions / last.per).toFixed(2),
            statement.sql,
          ]),
        )}`;
  const changes =
    last === undefined || last.counts.plannings.schemaChanges.length === 0
      ? ''
      : `\n\nField changes between two plannings of one key, plannings ${last.label}:\n\n${markdownTable(
          ['plannings', 'change'],
          last.counts.plannings.schemaChanges.map((row) => [
            (row.plannings / last.per).toFixed(2),
            row.change,
          ]),
        )}`;
  return `${markdownTable(['count', ...columns.map(({ label }) => label)], [...rows, ...totals])}${statements}${changes}`;
}
