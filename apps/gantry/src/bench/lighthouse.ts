import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { LighthouseRunError } from './lighthouse_errors.ts';
import type { LighthouseMetrics, NetworkSummary } from './types.ts';

export interface RunLighthouseOptions {
  /** RegExp source matching this product's per-query CH request URLs. */
  queryPathRegex: string;
  /** When set, write the full Lighthouse report to `<base>.report.html` + `<base>.lhr.json`. */
  artifactBasePath?: string;
  /**
   * Chrome flags. Deliberately omits `--ignore-certificate-errors`: a cold load
   * over h2 with the mkcert cert in the OS trust store proves genuine trust
   * (an untrusted cert would fail the navigation).
   */
  chromeFlags?: string[];
  /**
   * CPU slowdown multiplier for the simulated audit. Resolved by the config
   * layer (see `DEFAULT_BENCH_OPTIONS`), so there is no default here.
   */
  cpuSlowdownMultiplier: number;
}

/**
 * Wifi-class network throttling (Lighthouse's desktop profile: 40 ms RTT,
 * 10 Mbps) — observability dashboards are loaded on a desk, not slow 4G.
 */
const WIFI_THROTTLING = {
  rttMs: 40,
  throughputKbps: 10 * 1024,
  requestLatencyMs: 0,
  downloadThroughputKbps: 0,
  uploadThroughputKbps: 0,
};

/** Desktop screen emulation — no mobile viewport or device-scale-factor scaling. */
const DESKTOP_SCREEN = {
  mobile: false,
  width: 1350,
  height: 940,
  deviceScaleFactor: 1,
  disabled: false,
};

/** A network-request row from the Lighthouse `network-requests` audit, read defensively. */
interface NetworkItem {
  url?: string;
  protocol?: string;
  resourceType?: string;
  transferSize?: number;
}

function networkSummary(items: NetworkItem[]): NetworkSummary {
  let totalBytes = 0;
  for (const item of items) {
    if (typeof item.transferSize === 'number') {
      totalBytes += item.transferSize;
    }
  }
  return { totalRequests: items.length, totalBytes };
}

function networkItems(details: unknown): NetworkItem[] {
  if (!details || typeof details !== 'object') {
    return [];
  }
  const items = (details as { items?: unknown }).items;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.filter((item): item is NetworkItem => typeof item === 'object' && item !== null);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The subset of a Lighthouse result this harness reads. */
export interface LighthouseResultLike {
  runtimeError?: { code: string; message: string };
  categories: { performance?: { score: number | null } };
  audits: Record<string, { numericValue?: number | null; details?: unknown } | undefined>;
}

/**
 * Project a Lighthouse result onto {@link LighthouseMetrics}.
 *
 * Pure, so the h2 proof and the network accounting are testable without
 * driving a browser.
 *
 * @throws {LighthouseRunError} when the result carries a `runtimeError` — the
 * page failed to load or never painted, so every audit is `null`. Left alone
 * such a run looks like a successful load with no numbers, and the harness
 * medians a wall of nulls into the report.
 */
export function toMetrics(
  lhr: LighthouseResultLike,
  options: { url: string; queryPathRegex: string },
): LighthouseMetrics {
  if (lhr.runtimeError) {
    throw new LighthouseRunError({
      code: lhr.runtimeError.code,
      detail: lhr.runtimeError.message,
      url: options.url,
    });
  }

  const audit = (id: string): number | null => lhr.audits[id]?.numericValue ?? null;
  const queryRe = new RegExp(options.queryPathRegex);
  const items = networkItems(lhr.audits['network-requests']?.details);
  const protocolsOf = (rows: NetworkItem[]): string[] => [
    ...new Set(
      rows.map((item) => asString(item.protocol)).filter((p): p is string => p != null && p !== ''),
    ),
  ];
  const queryItems = items.filter((item) => {
    const itemUrl = asString(item.url);
    return itemUrl != null && queryRe.test(itemUrl);
  });

  return {
    performanceScore: lhr.categories.performance?.score ?? null,
    fcpMs: audit('first-contentful-paint'),
    lcpMs: audit('largest-contentful-paint'),
    speedIndexMs: audit('speed-index'),
    interactiveMs: audit('interactive'),
    totalBlockingTimeMs: audit('total-blocking-time'),
    cls: audit('cumulative-layout-shift'),
    protocols: protocolsOf(items),
    navProtocol: asString(items.find((item) => item.resourceType === 'Document')?.protocol),
    queryProtocols: protocolsOf(queryItems),
    queryRequestCount: queryItems.length,
    network: networkSummary(items),
  };
}

/**
 * Run a Lighthouse navigation audit against `url` using a launched headless
 * Chrome, returning the web-vitals plus the per-request protocols (for the h2
 * proof) and a count of product→CH query requests.
 *
 * @throws {LighthouseRunError} when the page could not be measured.
 */
export async function runLighthouse(
  url: string,
  options: RunLighthouseOptions,
): Promise<LighthouseMetrics> {
  const chrome = await launch({ chromeFlags: options.chromeFlags ?? ['--headless=new'] });
  try {
    const result = await lighthouse(url, {
      port: chrome.port,
      logLevel: 'error',
      output: options.artifactBasePath ? ['json', 'html'] : 'json',
      onlyCategories: ['performance'],
      // Desktop form factor + wifi network; CPU throttle stays configurable.
      formFactor: 'desktop',
      screenEmulation: DESKTOP_SCREEN,
      throttling: {
        ...WIFI_THROTTLING,
        cpuSlowdownMultiplier: options.cpuSlowdownMultiplier,
      },
    });
    if (!result) {
      throw new LighthouseRunError({
        code: 'NO_RESULT',
        detail: 'Lighthouse returned no result',
        url,
      });
    }

    if (options.artifactBasePath) {
      const reports = Array.isArray(result.report) ? result.report : [result.report];
      mkdirSync(path.dirname(options.artifactBasePath), { recursive: true });
      writeFileSync(`${options.artifactBasePath}.lhr.json`, reports[0] ?? '');
      if (reports[1]) {
        writeFileSync(`${options.artifactBasePath}.report.html`, reports[1]);
      }
    }

    return toMetrics(result.lhr, { url, queryPathRegex: options.queryPathRegex });
  } finally {
    await chrome.kill();
  }
}
