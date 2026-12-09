import { afterAll, beforeAll, describe } from 'vitest';
import type {
  FramesIntegrationContext,
  FramesIntegrationSuiteOptions,
} from './frames_integration_context.ts';
import type { SuiteContext } from './suite_context.ts';
import { runCatalogExpansionSuite } from './suites/catalog_expansion_suite.ts';
import { runChartSuite } from './suites/chart_suite.ts';
import { runContextSuite } from './suites/context_suite.ts';
import { runDataValueSuite } from './suites/data_value_suite.ts';
import { runDerivedTablesSuite } from './suites/derived_tables_suite.ts';
import { runExpressionsSuite } from './suites/expressions_suite.ts';
import { runFrameEmbeddingSuite } from './suites/frame_embedding_suite.ts';
import { runInteractionsSuite } from './suites/interactions_suite.ts';
import { runJoinSuite } from './suites/join_suite.ts';
import { runLiveUpdatesSuite } from './suites/live_updates_suite.ts';
import { runLogsSuite } from './suites/logs_suite.ts';
import { runMeasuresSuite } from './suites/measures_suite.ts';
import { runMetricsSuite } from './suites/metrics_suite.ts';
import { runOverlaysSuite } from './suites/overlays_suite.ts';
import { runPaginationSuite } from './suites/pagination_suite.ts';
import { runParamResolutionSuite } from './suites/param_resolution_suite.ts';
import { runReactivitySuite } from './suites/reactivity_suite.ts';
import { runScenariosSuite } from './suites/scenarios_suite.ts';
import { runTableSuite } from './suites/table_suite.ts';
import { runTimerangeSuite } from './suites/timerange_suite.ts';
import { runViewSuite } from './suites/view_suite.ts';
import { runVizSuite } from './suites/viz_suite.ts';

/** Registers database-backed integration tests for frame definitions using a supplied database context. */
export function runFramesIntegrationTests(options: FramesIntegrationSuiteOptions): void {
  const label = options.dbName ? ` (${options.dbName})` : '';

  describe(`Frames integration${label}`, () => {
    let ctx: FramesIntegrationContext;

    beforeAll(async () => {
      ctx = await options.create();
    });

    afterAll(async () => {
      await ctx?.dispose();
    });

    const get = (): SuiteContext => ({
      engine: ctx.engine,
      conventions: ctx.conventions,
      createDataset: () => ctx.createDataset(),
    });

    runDataValueSuite(get);
    runTableSuite(get);
    runPaginationSuite(get);
    runChartSuite(get);
    runVizSuite(get);
    runLogsSuite(get);
    runMetricsSuite(get);
    runMeasuresSuite(get);
    runViewSuite(get);
    runDerivedTablesSuite(get);
    runJoinSuite(get);
    runScenariosSuite(get);
    runTimerangeSuite(get);
    runLiveUpdatesSuite(get);
    runInteractionsSuite(get);
    runReactivitySuite(get);
    runExpressionsSuite(get);
    runFrameEmbeddingSuite(get);
    runParamResolutionSuite(get);
    runCatalogExpansionSuite(get);
    runOverlaysSuite(get);
    runContextSuite(get);
  });
}
