import path from 'node:path';
import { run } from '@noemata/app-bootstrap/run.ts';
import { createBenchClickHouseClient } from '../bench/ch_http.ts';
import { benchTarget } from '../bench/harness.ts';
import { emitBenchSpans, formatReport, summarizeCell, type CellSummary } from '../bench/report.ts';
import type { BenchTarget } from '../bench/types.ts';
import { CONFIG_OPTION, loadGantryConfig, resolveConfigPath } from '../config/load_config.ts';
import { PRODUCTS } from '../products/registry.ts';
import { readState } from '../products/state.ts';
import { resolveScenarios } from '../scenarios/registry.ts';
import { GANTRY_TELEMETRY } from '../gantry_telemetry.ts';

/** Shown by both `gantry --help` and `gantry bench --help`. */
export const BENCH_DESCRIPTION =
  'Run the Lighthouse + ClickHouse-cost benchmark across the configured products.';

export async function runBench(): Promise<void> {
  await run(
    async ({ args, logger }) => {
      const configPath = resolveConfigPath(process.cwd(), args.values.config);
      const config = await loadGantryConfig(configPath);
      const bench = config.bench;
      // Use saved origins as defaults; configured origins override them.
      const origins = { ...readState(configPath)?.origins, ...config.origins };
      const artifactDir = path.join(path.dirname(configPath), '.gantry', 'bench');
      const scenarios = resolveScenarios(config.scenarios);

      // Cells are (product × scenario × range).
      const targets: BenchTarget[] = [];
      for (const product of config.products) {
        const origin = origins[product];
        if (!origin) {
          logger.warn(
            `No origin for ${product} — set config.origins.${product} (or run \`gantry up\`). Skipping.`,
          );
          continue;
        }
        const definition = PRODUCTS[product];
        for (const scenario of scenarios) {
          for (const range of config.ranges) {
            targets.push({
              product,
              scenarioId: scenario.id,
              rangeLabel: range.label,
              url: scenario[product]({ origin, range }).url,
              queryPathRegex: definition.queryPathRegex,
            });
          }
        }
      }

      if (targets.length === 0) {
        logger.error('No bench targets resolved — configure origins for the products under test.');
        return;
      }

      // Report the cache state because query-cache clears leave data caches warm.
      const cacheNote = bench.clear_cache
        ? bench.clear_cache_scope === 'query'
          ? 'query cache only (data caches stay warm — not disk-cold)'
          : 'all caches (cold)'
        : 'off (warm)';
      logger.info(
        `Methodology: runs=${bench.runs} warmups=${bench.warmups} cache-clear=${cacheNote} ` +
          `ch-cost=${bench.collect_ch_cost} lighthouse=desktop/wifi cpu=${bench.cpu_slowdown_multiplier}x`,
      );

      const ch = createBenchClickHouseClient(config.clickhouse);
      const summaries: CellSummary[] = [];
      try {
        // Sequential by design: one measurement at a time on a quiet machine.
        for (const target of targets) {
          logger.info(`Benchmarking ${target.product}/${target.scenarioId}@${target.rangeLabel}`);
          const cellRuns = await benchTarget(target, {
            runs: bench.runs,
            warmups: bench.warmups,
            ch,
            clearCache: bench.clear_cache,
            clearCacheScope: bench.clear_cache_scope,
            collectChCost: bench.collect_ch_cost,
            cpuSlowdownMultiplier: bench.cpu_slowdown_multiplier,
            artifactDir,
            onProgress: (message) => logger.info(`  ${message}`),
          });
          summaries.push(summarizeCell(target, cellRuns));
        }
      } finally {
        await ch.close();
      }

      emitBenchSpans(summaries);
      logger.info(formatReport(summaries));
      logger.info(`\nLighthouse reports (HTML + JSON) written to ${artifactDir}`);
    },
    {
      telemetry: GANTRY_TELEMETRY,
      usage: 'gantry bench [--config <path>]',
      description: BENCH_DESCRIPTION,
      options: CONFIG_OPTION,
    },
  );
}
