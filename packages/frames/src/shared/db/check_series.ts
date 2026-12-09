import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { describeError } from '@noemata/std/error.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import { stringify } from '@noemata/std/stringify.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { DBDriver } from './db_driver.ts';
import type { DBEngine } from './db_engine.ts';
import type { ViewCompiler } from './view_compiler.ts';
import type { DBViewMetadata, SeriesDiagnostic, SeriesCounts } from './db_view_metadata.ts';

/** Runs bounded raw-series diagnostics, sharing equivalent reads across views. */
export function createSeriesChecker(
  engine: DBEngine,
  driver: Pick<DBDriver, 'queryDialect' | 'lookups'>,
  compiler: Pick<ViewCompiler, 'compile'>,
  instance: ViewInstanceNode,
): DBViewMetadata['checkSeries'] {
  return async (table, { timerange, signal, checks }) => {
    const binding = instance.parameterized.relations.get(table);
    if (binding === undefined) {
      return [];
    }
    const candidates = driver.lookups.cumulativeSamples(table, binding);
    const results = await mapConcurrent(
      candidates,
      2,
      async ({ measure, samples, cumulative, nonNullable, monotonic }) => {
        try {
          const compiled = compiler.compile(instance, samples, { timerange });
          const query = driver.lookups.cumulativeCheck(
            renderCompiledQuery(compiled, driver.queryDialect),
          );
          const key = stringify(query);
          let read = checks.get(key);
          if (read === undefined) {
            read = engine
              .query<SeriesCounts>(query, {
                kind: 'schema',
                signal,
                timeout: { ms: 10_000, onTimeout: 'reject' },
              })
              .then((rows) => rows[0]);
            checks.set(key, read);
          }
          const counts = await read;
          if (counts === undefined || Number(counts.samples) === 0) {
            return [
              {
                measure,
                message:
                  'No measure samples in the checked window; series identity and source contracts were not checked.',
              },
            ];
          }
          const diagnostics: SeriesDiagnostic[] = [];
          if (cumulative && Number(counts.conflicts) > 0) {
            diagnostics.push({
              measure,
              message: `${counts.conflicts} series timestamps contain conflicting sample values or histogram bounds. Check timeseries.identity and duplicate ingestion.`,
            });
          }
          if (cumulative && Number(counts.decreases) > 0) {
            diagnostics.push({
              measure,
              message: `${counts.decreases} cumulative samples decrease within the declared series and epoch. Check timeseries.identity and resets without a new accumulation_start.${monotonic ? ' This contradicts monotonic: true.' : ' Epoch-free resets can be expected.'}`,
            });
          }
          if (nonNullable && Number(counts.nulls) > 0) {
            diagnostics.push({
              measure,
              message: `${counts.nulls} series timestamps contain NULL values, contradicting nullable: false.`,
            });
          }
          return diagnostics;
        } catch (error) {
          signal.throwIfAborted();
          return [{ measure, message: `Series check inconclusive: ${describeError(error)}` }];
        }
      },
    );
    signal.throwIfAborted();
    return results.flat();
  };
}
