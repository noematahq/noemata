import type { ClickHouseClient } from '@clickhouse/client';
import type { CacheClearScope } from '../config/gantry_config.ts';
import { clickHouseCostForWindow } from './ch_cost.ts';
import { clearWithRetry } from './clear_cache.ts';
import { runLighthouse } from './lighthouse.ts';
import type { BenchRun, BenchTarget, LighthouseMetrics } from './types.ts';

export interface BenchOptions {
  runs: number;
  warmups: number;
  ch: ClickHouseClient;
  /** Drop ClickHouse caches before every run. */
  clearCache: boolean;
  /** Which caches `clearCache` drops. */
  clearCacheScope: CacheClearScope;
  /** Collect per-run ClickHouse server cost from `system.query_log`. */
  collectChCost: boolean;
  /** CPU slowdown multiplier for the Lighthouse audit. */
  cpuSlowdownMultiplier: number;
  /** When set, write the full Lighthouse report (HTML + JSON) per measured run here. */
  artifactDir?: string;
  onProgress?: (message: string) => void;
}

function emptyMetrics(): LighthouseMetrics {
  return {
    performanceScore: null,
    fcpMs: null,
    lcpMs: null,
    speedIndexMs: null,
    interactiveMs: null,
    totalBlockingTimeMs: null,
    cls: null,
    protocols: [],
    navProtocol: null,
    queryProtocols: [],
    queryRequestCount: 0,
    network: { totalRequests: 0, totalBytes: 0 },
  };
}

async function runOnce(
  target: BenchTarget,
  options: BenchOptions,
  cacheCleared: boolean | null,
  artifactBasePath?: string,
): Promise<BenchRun> {
  const startedAtMs = Date.now();
  try {
    const metrics = await runLighthouse(target.url, {
      queryPathRegex: target.queryPathRegex,
      cpuSlowdownMultiplier: options.cpuSlowdownMultiplier,
      artifactBasePath,
    });
    const finishedAtMs = Date.now();
    const ch = options.collectChCost
      ? await clickHouseCostForWindow(options.ch, {
          fromMs: startedAtMs - 1000,
          toMs: finishedAtMs + 2000,
        }).catch(() => null)
      : null;
    return { metrics, ch, cacheCleared, startedAtMs, finishedAtMs };
  } catch (error) {
    return {
      metrics: emptyMetrics(),
      ch: null,
      cacheCleared,
      startedAtMs,
      finishedAtMs: Date.now(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Run the cold-run loop for one cell: optional warmups, then N runs, each
 * preceded by a ClickHouse cache clear. Lighthouse drives a fresh headless
 * Chrome per run. The caller MUST run one cell at a time on a quiet machine —
 * concurrent measurement contaminates CPU/timings (the eval's critical lesson).
 */
export async function benchTarget(target: BenchTarget, options: BenchOptions): Promise<BenchRun[]> {
  for (let warmup = 0; warmup < options.warmups; warmup++) {
    if (options.clearCache) {
      await clearWithRetry(options.ch, options.clearCacheScope);
    }
    await runOnce(target, options, null);
  }

  const runs: BenchRun[] = [];
  for (let run = 0; run < options.runs; run++) {
    let cacheCleared: boolean | null = null;
    if (options.clearCache) {
      const cleared = await clearWithRetry(options.ch, options.clearCacheScope);
      cacheCleared = cleared.ok;
      // A partial clear silently makes the run warm, so name the statement that
      // refused rather than leaving the operator to infer it from the report.
      for (const statement of cleared.statements.filter((s) => !s.ok)) {
        options.onProgress?.(`cache clear failed: ${statement.sql} — ${statement.error}`);
      }
    }
    const artifactBasePath = options.artifactDir
      ? `${options.artifactDir}/${target.product}__${target.scenarioId}__${target.rangeLabel}__run${run + 1}`
      : undefined;
    const result = await runOnce(target, options, cacheCleared, artifactBasePath);
    runs.push(result);
    options.onProgress?.(
      `${target.product}/${target.scenarioId}@${target.rangeLabel} run ${run + 1}/${options.runs}: ` +
        `score=${result.metrics.performanceScore} lcp=${result.metrics.lcpMs} ` +
        `q=${result.metrics.queryRequestCount} chExec=${result.ch?.dashboard.execMsSum ?? '-'}ms` +
        (result.error ? ` ERROR ${result.error}` : ''),
    );
  }
  return runs;
}
