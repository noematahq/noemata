import type { FileEntry } from '@noemata/cwd/file_system';
import type { RouteTrie } from '@noemata/frames/shared/store/route_trie.ts';
import { buildRouteTrie } from '@noemata/frames/shared/store/route_trie.ts';

/**
 * The workspace every story shares: the files it contains and the titles they
 * declare.
 *
 * It lives here rather than beside any one feature's stories because more than
 * one of them answers questions about it — the rail draws its tree, and the
 * mocked workspace resolves routes against it — and two descriptions of one
 * imaginary workspace drift.
 */
const STORY_WORKSPACE_PATHS = [
  '@frames/@opentelemetry/services/index.frame.json',
  '@frames/@opentelemetry/services/{ServiceName}/index.frame.json',
  '@frames/@opentelemetry/services/{ServiceName}/logs.page.json',
  '@frames/@opentelemetry/services/{ServiceName}/traces.page.json',
  '@frames/@opentelemetry/services/{ServiceName}/metrics.page.json',
  '@frames/@opentelemetry/logs.frame.json',
  '@frames/@opentelemetry/traces.frame.json',
  '@frames/@opentelemetry/metrics/counters.frame.json',
  '@frames/@opentelemetry/metrics/histograms.frame.json',
  '@frames/@claude_code/sessions/index.frame.json',
  '@frames/@claude_code/sessions/{SessionId}/index.frame.json',
  '@frames/@claude_code/usage.frame.json',
  '@frames/@noemata/docs/index.md',
  '@frames/@noemata/docs/frames.md',
  '@frames/ops/index.frame.json',
  '@frames/ops/processes.page.json',
  '@frames/ops/network.page.json',
];

/** Authored titles, by route. A frame with none is not a destination. */
export const STORY_FRAME_TITLES: Record<string, string> = {
  '@opentelemetry/services': 'Services',
  '@opentelemetry/services/{ServiceName}': '{{ServiceName}}',
  '@opentelemetry/services/{ServiceName}/logs': 'Logs',
  '@opentelemetry/services/{ServiceName}/traces': 'Traces',
  '@opentelemetry/services/{ServiceName}/metrics': 'Metrics',
  '@opentelemetry/logs': 'Logs',
  '@opentelemetry/traces': 'Traces',
  '@opentelemetry/metrics/counters': 'Counters',
  '@opentelemetry/metrics/histograms': 'Histograms',
  '@claude_code/sessions': 'Sessions',
  '@claude_code/sessions/{SessionId}': '{{SessionId}}',
  '@claude_code/usage': 'Usage',
  ops: 'Ops',
  'ops/processes': 'Processes',
  'ops/network': 'Network',
};

/** The story workspace's routes, through the real trie builder. */
export const STORY_ROUTE_TRIE: RouteTrie = buildRouteTrie({
  entries: new Map<string, FileEntry>(
    STORY_WORKSPACE_PATHS.map((path) => [path, { path, hash: 'h' }]),
  ),
});
