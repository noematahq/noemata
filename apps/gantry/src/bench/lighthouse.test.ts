import { describe, expect, it } from 'vitest';
import { LighthouseRunError } from './lighthouse_errors.ts';
import { toMetrics, type LighthouseResultLike } from './lighthouse.ts';

const OPTIONS = { url: 'https://localhost:3000/@frames/@opentelemetry', queryPathRegex: '/_proxy' };

function lhr(over: Partial<LighthouseResultLike> = {}): LighthouseResultLike {
  return {
    categories: { performance: { score: 0.86 } },
    audits: {
      'first-contentful-paint': { numericValue: 652 },
      'largest-contentful-paint': { numericValue: 1848 },
      'speed-index': { numericValue: 900 },
      interactive: { numericValue: 2100 },
      'total-blocking-time': { numericValue: 185 },
      'cumulative-layout-shift': { numericValue: 0.035 },
      'network-requests': {
        details: {
          items: [
            {
              url: 'https://localhost:3000/',
              resourceType: 'Document',
              protocol: 'h2',
              transferSize: 2_000,
            },
            {
              url: 'https://localhost:3000/assets/app.js',
              resourceType: 'Script',
              protocol: 'h2',
              transferSize: 400_000,
            },
            {
              url: 'https://localhost:3000/_proxy?q=1',
              resourceType: 'XHR',
              protocol: 'h2',
              transferSize: 1_000,
            },
            {
              url: 'https://localhost:3000/_proxy?q=2',
              resourceType: 'XHR',
              protocol: 'h2',
              transferSize: 3_000,
            },
          ],
        },
      },
    },
    ...over,
  };
}

describe('toMetrics', () => {
  it('reads the vitals, network totals and query requests', () => {
    expect(toMetrics(lhr(), OPTIONS)).toEqual({
      performanceScore: 0.86,
      fcpMs: 652,
      lcpMs: 1848,
      speedIndexMs: 900,
      interactiveMs: 2100,
      totalBlockingTimeMs: 185,
      cls: 0.035,
      protocols: ['h2'],
      navProtocol: 'h2',
      queryProtocols: ['h2'],
      queryRequestCount: 2,
      network: { totalRequests: 4, totalBytes: 406_000 },
    });
  });

  // The h2 proof is per-category: a document over h2 whose ClickHouse queries
  // downgraded must be visible, so the two protocol sets stay separate.
  it('reports query protocols separately from the document', () => {
    const items = lhr().audits['network-requests']!.details as { items: { protocol: string }[] };
    items.items[2].protocol = 'http/1.1';
    const metrics = toMetrics(
      lhr({ audits: { ...lhr().audits, 'network-requests': { details: items } } }),
      OPTIONS,
    );
    expect(metrics.navProtocol).toBe('h2');
    expect(metrics.queryProtocols.sort()).toEqual(['h2', 'http/1.1']);
  });

  it('ignores requests that are not this product’s queries', () => {
    expect(
      toMetrics(lhr(), { ...OPTIONS, queryPathRegex: '/api/ds/query' }).queryRequestCount,
    ).toBe(0);
  });

  // A failed load still resolves with every audit null; without this it would be
  // summarized as a successful run carrying no numbers.
  it('throws on a runtime error rather than returning null metrics', () => {
    const failed = lhr({
      runtimeError: { code: 'NO_FCP', message: 'The page did not paint any content.' },
    });
    expect(() => toMetrics(failed, OPTIONS)).toThrow(LighthouseRunError);
    try {
      toMetrics(failed, OPTIONS);
    } catch (error) {
      expect(LighthouseRunError.is(error)).toBe(true);
      expect((error as LighthouseRunError).code).toBe('NO_FCP');
      expect((error as Error).message).toContain(OPTIONS.url);
    }
  });

  it('tolerates a missing network-requests audit', () => {
    const metrics = toMetrics(
      lhr({ audits: { 'first-contentful-paint': { numericValue: 10 } } }),
      OPTIONS,
    );
    expect(metrics).toMatchObject({
      fcpMs: 10,
      lcpMs: null,
      protocols: [],
      navProtocol: null,
      queryRequestCount: 0,
      network: { totalRequests: 0, totalBytes: 0 },
    });
  });
});
