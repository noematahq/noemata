import type { GantryProduct } from '../config/gantry_config.ts';

/** Lighthouse navigation metrics for one cold load. */
export interface LighthouseMetrics {
  /** Lighthouse performance score, 0..1. */
  performanceScore: number | null;
  fcpMs: number | null;
  lcpMs: number | null;
  speedIndexMs: number | null;
  interactiveMs: number | null;
  totalBlockingTimeMs: number | null;
  cls: number | null;
  /** Distinct `nextHopProtocol`s across network requests (h2 proof). */
  protocols: string[];
  /** Protocol of the navigation document request. */
  navProtocol: string | null;
  /** Distinct protocols among the product→ClickHouse query requests (h2 proof for the queries). */
  queryProtocols: string[];
  /** Count of product→ClickHouse query requests in the network trace. */
  queryRequestCount: number;
  /** Breakdown of every network request the page made. */
  network: NetworkSummary;
}

/** Network-request breakdown for one load, from the Lighthouse `network-requests` trace. */
export interface NetworkSummary {
  totalRequests: number;
  /** Total bytes transferred over the wire (compressed). */
  totalBytes: number;
}

/** ClickHouse server cost for one query category in a run window. */
export interface ClickHouseCategoryCost {
  queryCount: number;
  execMsSum: number;
  readRowsSum: number;
}

/**
 * ClickHouse server cost for a run window (from `system.query_log`), split by
 * what each query touched so dashboard data work is separable from the product's
 * other traffic (file store / working dir, schema & catalog introspection, system
 * tables). Accurate on a dedicated CH; on a shared CH other tenants add noise.
 */
export interface ClickHouseCost {
  /** Queries that read the OTel data tables the dashboards render (`otel_*`). */
  dashboard: ClickHouseCategoryCost;
  /** Everything else the product ran against ClickHouse. */
  other: ClickHouseCategoryCost;
}

/** One cold run of one (product, dashboard, range) cell. */
export interface BenchRun {
  metrics: LighthouseMetrics;
  ch: ClickHouseCost | null;
  cacheCleared: boolean | null;
  startedAtMs: number;
  finishedAtMs: number;
  error?: string;
}

/** The fully-resolved cell the harness loads. */
export interface BenchTarget {
  product: GantryProduct;
  /** The `Scenario` id this cell benches. */
  scenarioId: string;
  rangeLabel: string;
  /** Absolute URL to load (already carrying the frozen range params). */
  url: string;
  /** RegExp source matching this product's per-query CH request URLs. */
  queryPathRegex: string;
}
