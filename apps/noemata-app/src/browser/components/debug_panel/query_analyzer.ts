import { useMemo } from 'react';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { boundFrameId } from '@noemata/frames/shared/store/file_frame.ts';
import type {
  BrowserCommandHost,
  BrowserCommandRegistry,
} from '../../commands/create_browser_command_registry.ts';
import { useBrowserCommandHost } from '../../commands/use_browser_command_host.ts';
import { useBrowserCommandRegistry } from '../../commands/use_browser_command_registry.ts';
import { queryAnalysis, type QueryAnalysis } from './query_analysis.ts';
import type { QueryAnalysisRequest } from './query_execution_row.ts';

/**
 * Runs `resource/analyze` for the plan of one query and returns what the
 * query drawer lists. Rejects when the command fails, and with an
 * `AbortError` when `signal` aborts.
 */
export type QueryAnalyzer = (
  request: QueryAnalysisRequest,
  signal: AbortSignal,
) => Promise<QueryAnalysis>;

/**
 * Returns a {@link QueryAnalyzer} that runs `resource/analyze` through
 * `registry` with `request` as its only demand record and execution row. The
 * server analyzes the user's draft at the workspace's pinned revision and
 * reads nothing from the database. The frame store of `host` gives each
 * declaration's resources file its frame, for the link to its page.
 */
export function createQueryAnalyzer(
  registry: BrowserCommandRegistry,
  host: BrowserCommandHost,
): QueryAnalyzer {
  return async (request, signal) => {
    // The drawer shows the result, so the command's output is dropped.
    const io = createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal);
    const result = await registry.run(
      'resource/analyze',
      'json',
      {
        demands: [{ plan: request.plan, demand: request.demand }],
        executions: [request.execution],
        ...(request.referenceTime !== null && { reference_time: request.referenceTime }),
      },
      { io, signal, host, emit: () => {} },
    );
    return queryAnalysis(result, request.plan, (path) =>
      boundFrameId(host.frameStore.fileFrameOf(path)),
    );
  };
}

/**
 * Returns the {@link QueryAnalyzer} of the app's command registry and the
 * workspace's command host. Call it inside `BrowserCommandRegistryProvider`
 * and `WorkspaceProvider`.
 */
export function useQueryAnalyzer(): QueryAnalyzer {
  const registry = useBrowserCommandRegistry();
  const host = useBrowserCommandHost();
  return useMemo(() => createQueryAnalyzer(registry, host), [registry, host]);
}
