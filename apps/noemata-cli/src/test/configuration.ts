import type { FrameTestCase } from '@noemata/frames/shared/runner/test_frames.ts';
import { DEFAULT_TEST_MAX_WINDOW_MS } from '@noemata/frames/shared/runner/test_window.ts';

/** Default parallelism for CLI tests and online edit hooks. */
export const DEFAULT_TEST_CONCURRENCY = 4;

/** Options used only for live frame and workflow tests. */
export interface TestConfiguration {
  cases: FrameTestCase[];
  routes: readonly string[];
  maxWindowMs: number;
  concurrency: number;
  roundTimerange: boolean;
  /** Whether each rendered page also opens the drawers its triggers embed. */
  triggers: boolean;
}

/** Default live checks for an edit hook or integration install. */
export function defaultTestConfiguration(): TestConfiguration {
  return {
    cases: [],
    routes: [],
    maxWindowMs: DEFAULT_TEST_MAX_WINDOW_MS,
    concurrency: DEFAULT_TEST_CONCURRENCY,
    roundTimerange: true,
    triggers: true,
  };
}
