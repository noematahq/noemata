import { type Span, trace } from '@opentelemetry/api';
import { type Stats, median, stats } from './stats.ts';
import type { BenchRun, BenchTarget, ClickHouseCategoryCost, ClickHouseCost } from './types.ts';

/** Medianed summary of one (product, scenario, range) cell. */
export interface CellSummary {
  product: string;
  scenarioId: string;
  rangeLabel: string;
  runs: number;
  errored: number;
  cacheClearedRuns: number;
  performanceScore: number | null;
  fcpMs: number | null;
  /** Full dispersion (median + min/p95/max + MAD) for LCP, the headline load metric. */
  lcp: Stats | null;
  speedIndexMs: number | null;
  interactiveMs: number | null;
  totalBlockingTimeMs: number | null;
  cls: number | null;
  /** Product→ClickHouse query requests seen in the browser network trace. */
  queryRequestCount: number | null;
  /** All network requests the page made, and their total transferred bytes. */
  totalRequests: number | null;
  totalBytes: number | null;
  protocols: string[];
  /** Every ok run's document AND its ClickHouse query requests resolved over h2. */
  allH2: boolean;
  /** Server-side cost of the dashboard's data queries (`otel_*`). */
  chDashboard: ClickHouseCategoryCost | null;
  /** Server-side cost of the product's other ClickHouse traffic (file store, catalog, system). */
  chOther: ClickHouseCategoryCost | null;
}

/** Median each field of a ClickHouse cost category across a cell's ok runs. */
function medianCategory(
  runs: BenchRun[],
  pick: (cost: ClickHouseCost) => ClickHouseCategoryCost,
): ClickHouseCategoryCost | null {
  const costs = runs
    .map((run) => (run.ch ? pick(run.ch) : null))
    .filter((cost): cost is ClickHouseCategoryCost => cost != null);
  if (costs.length === 0) {
    return null;
  }
  return {
    queryCount: median(costs.map((cost) => cost.queryCount)) ?? 0,
    execMsSum: median(costs.map((cost) => cost.execMsSum)) ?? 0,
    readRowsSum: median(costs.map((cost) => cost.readRowsSum)) ?? 0,
  };
}

/** Aggregate a cell's cold runs into medians (errored runs excluded from metrics). */
export function summarizeCell(target: BenchTarget, runs: BenchRun[]): CellSummary {
  const ok = runs.filter((run) => !run.error);
  const protocols = [...new Set(ok.flatMap((run) => run.metrics.protocols))].sort();
  return {
    product: target.product,
    scenarioId: target.scenarioId,
    rangeLabel: target.rangeLabel,
    runs: runs.length,
    errored: runs.length - ok.length,
    cacheClearedRuns: runs.filter((run) => run.cacheCleared).length,
    performanceScore: median(ok.map((run) => run.metrics.performanceScore)),
    fcpMs: median(ok.map((run) => run.metrics.fcpMs)),
    lcp: stats(ok.map((run) => run.metrics.lcpMs)),
    speedIndexMs: median(ok.map((run) => run.metrics.speedIndexMs)),
    interactiveMs: median(ok.map((run) => run.metrics.interactiveMs)),
    totalBlockingTimeMs: median(ok.map((run) => run.metrics.totalBlockingTimeMs)),
    cls: median(ok.map((run) => run.metrics.cls)),
    queryRequestCount: median(ok.map((run) => run.metrics.queryRequestCount)),
    totalRequests: median(ok.map((run) => run.metrics.network.totalRequests)),
    totalBytes: median(ok.map((run) => run.metrics.network.totalBytes)),
    protocols,
    // The h2 proof covers the document AND the ClickHouse query requests — a
    // dashboard whose queries silently downgraded to h1 must not pass.
    allH2:
      ok.length > 0 &&
      ok.every(
        (run) =>
          run.metrics.navProtocol === 'h2' &&
          run.metrics.queryProtocols.every((protocol) => protocol === 'h2'),
      ),
    chDashboard: medianCategory(ok, (cost) => cost.dashboard),
    chOther: medianCategory(ok, (cost) => cost.other),
  };
}

function formatBytes(bytes: number | null): string {
  if (bytes == null) {
    return 'n/a';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)}KB`;
  }
  return `${bytes}B`;
}

function formatCategory(cost: ClickHouseCategoryCost | null): string {
  if (!cost) {
    return 'n/a';
  }
  return `${cost.execMsSum}ms / ${cost.readRowsSum} rows / ${cost.queryCount}q`;
}

/** Render the summaries as a readable text report. */
export function formatReport(summaries: CellSummary[]): string {
  const lines: string[] = [];
  for (const cell of summaries) {
    const okRuns = cell.runs - cell.errored;
    const lcp = cell.lcp
      ? `${cell.lcp.median}ms (min ${cell.lcp.min} / p95 ${cell.lcp.p95} / max ${cell.lcp.max}, mad ${cell.lcp.mad}, n ${cell.lcp.n})`
      : 'n/a';
    lines.push(
      `\n### ${cell.product} · ${cell.scenarioId} · ${cell.rangeLabel} ` +
        `(${okRuns}/${cell.runs} ok, cache-cleared ${cell.cacheClearedRuns})`,
    );
    lines.push(
      `  score=${cell.performanceScore} fcp=${cell.fcpMs}ms lcp=${lcp} ` +
        `speedIndex=${cell.speedIndexMs}ms tti=${cell.interactiveMs}ms tbt=${cell.totalBlockingTimeMs}ms cls=${cell.cls}`,
    );
    lines.push(
      `  network: ${cell.totalRequests} reqs / ${formatBytes(cell.totalBytes)} ` +
        `(${cell.queryRequestCount} CH queries) allH2=${cell.allH2} protocols=[${cell.protocols.join(', ')}]`,
    );
    lines.push(
      `  ch dashboard: ${formatCategory(cell.chDashboard)} · other: ${formatCategory(cell.chOther)}`,
    );
    // Methodology caveats, so a reader never mistakes warm or data-less numbers
    // for cold, data-complete ones.
    if (okRuns > 0 && cell.cacheClearedRuns < okRuns) {
      lines.push(
        `  ⚠ warm cache: ${okRuns - cell.cacheClearedRuns}/${okRuns} run(s) ran without a ClickHouse cache clear — ` +
          'timings reflect warm caches (set bench.clear_cache against a writable CH).',
      );
    }
    if (cell.queryRequestCount === 0) {
      lines.push(
        '  ⚠ no ClickHouse query requests observed — the dashboard may not have loaded data; ' +
          'LCP/TTI then measure page paint, not a data-complete render.',
      );
    }
  }
  return lines.join('\n');
}

/** Emit one OTel span per cell so bench runs are themselves observable in ClickHouse. */
export function emitBenchSpans(summaries: CellSummary[]): void {
  const tracer = trace.getTracer('@noemata/gantry');
  for (const cell of summaries) {
    const span = tracer.startSpan('gantry.bench.cell');
    span.setAttributes({
      'gantry.product': cell.product,
      'gantry.scenario': cell.scenarioId,
      'gantry.range': cell.rangeLabel,
      'gantry.runs': cell.runs,
      'gantry.errored': cell.errored,
      'gantry.cache_cleared_runs': cell.cacheClearedRuns,
      'gantry.all_h2': cell.allH2,
    });
    // Null metrics are omitted, never sent as a sentinel: a -1 would corrupt any
    // avg()/quantile() over these spans in ClickHouse.
    setIfNumber(span, 'gantry.performance_score', cell.performanceScore);
    setIfNumber(span, 'gantry.fcp_ms', cell.fcpMs);
    setIfNumber(span, 'gantry.lcp_ms', cell.lcp?.median ?? null);
    setIfNumber(span, 'gantry.lcp_p95_ms', cell.lcp?.p95 ?? null);
    setIfNumber(span, 'gantry.speed_index_ms', cell.speedIndexMs);
    setIfNumber(span, 'gantry.network_requests', cell.totalRequests);
    setIfNumber(span, 'gantry.network_bytes', cell.totalBytes);
    setIfNumber(span, 'gantry.query_request_count', cell.queryRequestCount);
    setIfNumber(span, 'gantry.ch_dashboard_exec_ms', cell.chDashboard?.execMsSum ?? null);
    setIfNumber(span, 'gantry.ch_dashboard_read_rows', cell.chDashboard?.readRowsSum ?? null);
    setIfNumber(span, 'gantry.ch_dashboard_query_count', cell.chDashboard?.queryCount ?? null);
    setIfNumber(span, 'gantry.ch_other_exec_ms', cell.chOther?.execMsSum ?? null);
    setIfNumber(span, 'gantry.ch_other_query_count', cell.chOther?.queryCount ?? null);
    span.end();
  }
}

function setIfNumber(span: Span, key: string, value: number | null): void {
  if (value != null) {
    span.setAttribute(key, value);
  }
}
