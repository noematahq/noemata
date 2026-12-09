import { useEffect, useMemo, useState } from 'react';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import type { QueryAnalysis } from './query_analysis.ts';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { queryAnalysisRequest } from './query_execution_row.ts';

/**
 * The analysis of a query's plan in the drawer:
 * - `missing`: the query has no plan, or the capture holds no demand record of its plan.
 * - `loading`: the command runs.
 * - `error`: the command failed, with its message.
 * - `analysis`: the command's result for the plan.
 */
export type QueryAnalysisState =
  | { missing: 'plan' | 'demand' }
  | { loading: true }
  | { error: string }
  | { analysis: QueryAnalysis };

/**
 * Runs `analyzer` for the plan of `query` while the calling component is
 * mounted. Unmounting the component or passing another query or analyzer
 * aborts the request in flight.
 */
export function useQueryAnalysis(analyzer: QueryAnalyzer, query: RunQuery): QueryAnalysisState {
  const input = useMemo(() => queryAnalysisRequest(query), [query]);
  const [settled, setSettled] = useState<{
    input: typeof input;
    state: QueryAnalysisState;
  } | null>(null);

  useEffect(() => {
    if (!('request' in input)) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    analyzer(input.request, signal).then(
      (analysis) => {
        if (!signal.aborted) {
          setSettled({ input, state: { analysis } });
        }
      },
      (error: unknown) => {
        if (!signal.aborted) {
          setSettled({
            input,
            state: { error: error instanceof Error ? error.message : String(error) },
          });
        }
      },
    );
    return () => controller.abort();
  }, [analyzer, input]);

  if (!('request' in input)) {
    return input;
  }
  return settled?.input === input ? settled.state : { loading: true };
}
