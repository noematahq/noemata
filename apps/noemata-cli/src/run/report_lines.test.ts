import { describe, expect, it } from 'vitest';
import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { errorLines, previewLines, summaryLines, treeLines } from './report_lines.ts';
import type { RunReport } from './run_report.ts';

function query(overrides: Partial<RunQuery> = {}): RunQuery {
  return {
    id: 'span-1',
    owner: { id: 'root' },
    sourceSQL: 'SELECT 1',
    compiledSQL: 'SELECT 1',
    start: 1_000,
    end: 1_100,
    status: 'ok',
    ...overrides,
  };
}

function inspectable(overrides: Partial<RunInspectable>): RunInspectable {
  return { id: 'root', queries: [], errors: [], children: [], ...overrides };
}

function report(overrides: Partial<RunReport> = {}): RunReport {
  return {
    runId: 'run-1',
    ok: true,
    routeId: 'services/checkout',
    path: '@frames/services/checkout.frame.json',
    params: {},
    window: { requested: null, effective: null },
    settled: true,
    startedAt: 0,
    durationMs: 1_421,
    errors: [],
    failedQueries: [],
    viewIssues: [],
    pendingNodes: [],
    telemetryRecording: true,
    stats: {
      queryCount: 2,
      cachedQueryCount: 0,
      inMemoryQueryCount: 0,
      dbTimeMs: 450,
      errorCount: 0,
      loadEnd: 0,
    },
    preview: null,
    telemetry: { inspectables: [], loadStart: 0 },
    ...overrides,
  };
}

describe('summaryLines', () => {
  it('leads with duration, query count and DB time', () => {
    expect(summaryLines(report())).toEqual(['services/checkout — 1.4s · 2 queries · 450ms DB']);
  });

  it('singularizes a lone query', () => {
    const lines = summaryLines(
      report({
        stats: {
          queryCount: 1,
          cachedQueryCount: 0,
          inMemoryQueryCount: 0,
          dbTimeMs: 10,
          errorCount: 0,
          loadEnd: 0,
        },
      }),
    );
    expect(lines[0]).toContain('1 query ·');
  });

  it('adds the backend totals when they were reported', () => {
    const lines = summaryLines(
      report({
        stats: {
          queryCount: 1,
          cachedQueryCount: 0,
          inMemoryQueryCount: 0,
          dbTimeMs: 10,
          scannedRows: 1_800_000,
          scannedBytes: 412_000_000,
          errorCount: 0,
          loadEnd: 0,
        },
      }),
    );
    expect(lines[0]).toContain('1,800,000 rows');
    expect(lines[0]).toContain('412 MB');
  });

  it('names in-memory queries in the headline, since the tree omits them', () => {
    const lines = summaryLines(
      report({
        stats: {
          queryCount: 2,
          cachedQueryCount: 0,
          inMemoryQueryCount: 3,
          dbTimeMs: 450,
          errorCount: 0,
          loadEnd: 0,
        },
      }),
    );
    expect(lines[0]).toContain('2 queries · 450ms DB · 3 in-memory');
  });

  it('says the counts were not recorded rather than printing zeroes', () => {
    // Every total would read zero, which is indistinguishable from a frame that
    // issued nothing at all.
    const lines = summaryLines(report({ telemetryRecording: false }));
    expect(lines[0]).toBe('services/checkout — 1.4s · query telemetry not recorded');
  });

  it('says nothing about in-memory queries when there were none', () => {
    expect(summaryLines(report())[0]).not.toContain('in-memory');
  });

  it('names cache-served reads apart from what the backend ran', () => {
    // `2 queries` has to mean two executions — otherwise perf triage off this
    // line over-reports the database. The reads that shared them are still
    // said out loud, so the count doesn't just look short.
    const lines = summaryLines(
      report({
        stats: {
          queryCount: 2,
          cachedQueryCount: 3,
          inMemoryQueryCount: 0,
          dbTimeMs: 450,
          errorCount: 0,
          loadEnd: 0,
        },
      }),
    );
    expect(lines[0]).toContain('2 queries · 450ms DB · 3 cached');
  });

  it('says whether the window came from --window or from the page', () => {
    const stats = {
      queryCount: 1,
      cachedQueryCount: 0,
      inMemoryQueryCount: 0,
      dbTimeMs: 10,
      errorCount: 0,
      loadEnd: 0,
      timerange: { start: Date.UTC(2026, 6, 25, 13, 12), end: Date.UTC(2026, 6, 25, 14, 12) },
    };
    expect(summaryLines(report({ stats }))[1]).toBe(
      'window 2026-07-25T13:12:00.000Z → 2026-07-25T14:12:00.000Z (page default)',
    );
    expect(
      summaryLines(
        report({ stats, window: { requested: { from: 'now-1h', to: 'now' }, effective: null } }),
      )[1],
    ).toContain('(requested)');
  });
});

describe('errorLines', () => {
  it('is empty for a clean run', () => {
    expect(errorLines(report())).toEqual([]);
  });

  it('names the block and pointer behind each error', () => {
    expect(
      errorLines(
        report({
          errors: [
            { message: 'Unknown column', pointer: '/page/1', readablePath: 'latency_chart/0' },
            { message: 'escaped' },
          ],
        }),
      ),
    ).toEqual(['latency_chart/0 [/page/1]: Unknown column', 'services/checkout: escaped']);
  });

  it('lists a rejected query with its first line of reason', () => {
    expect(
      errorLines(
        report({
          failedQueries: [
            {
              id: 's',
              owner: 'log_table',
              label: 'DESCRIBE (SELECT * FROM logs)',
              message: 'Unknown expression or function identifier `ScopeName`\nin scope …',
            },
            { id: 's2', owner: 'kpi', label: 'SELECT count()' },
          ],
        }),
      ),
    ).toEqual([
      'log_table: query failed — DESCRIBE (SELECT * FROM logs): Unknown expression or function identifier `ScopeName`',
      'kpi: query failed — SELECT count()',
    ]);
  });

  it('reports the nodes a stuck render left pending', () => {
    expect(
      errorLines(report({ settled: false, pendingNodes: ['/page/2 (@block/table)'] })),
    ).toEqual(['did not settle: /page/2 (@block/table)']);
  });
});

describe('treeLines', () => {
  /** Split a query line into its label and its facts, so exact padding isn't asserted. */
  const parts = (line: string): [string, string] => {
    const [label, facts] = line.split(/\s{2,}/).filter(Boolean);
    return [label, facts];
  };

  it('nests each query under the block that issued it', () => {
    const lines = treeLines([
      inspectable({
        id: 'latency_chart',
        queries: [query({ id: 'a', sourceSQL: 'SELECT _time_bucket\nFROM traces' })],
      }),
    ]);
    expect(lines[0]).toBe('latency_chart');
    // A statement's own line breaks are normalized away; wrapping is what
    // decides the rows, so a short one stays a single line.
    expect(parts(lines[1])).toEqual(['└─ SELECT _time_bucket FROM traces', '100ms']);
  });

  it('appends the facts a query reported, and nothing it did not', () => {
    const [, line] = treeLines([
      inspectable({
        queries: [
          query({
            scannedRows: 1_800_000,
            scannedBytes: 412_000_000,
            serverElapsedMs: 210,
            memoryBytes: 64_000_000,
            cache: 'miss',
          }),
        ],
      }),
    ]);
    expect(parts(line)[1]).toBe(
      '100ms · 1,800,000 rows · 412 MB · 210ms server · 64 MB peak · miss',
    );
  });

  it('reports only the duration when the backend said nothing else', () => {
    const [, line] = treeLines([inspectable({ queries: [query()] })]);
    expect(parts(line)[1]).toBe('100ms');
  });

  it('flags a query that did not complete', () => {
    const [, line] = treeLines([inspectable({ queries: [query({ status: 'error' })] })]);
    expect(parts(line)[1]).toBe('100ms · error');
  });

  it('prefers the semantic statement as the label — it names the view, not the physical table', () => {
    const [, line] = treeLines([
      inspectable({
        queries: [
          query({
            semanticSQL: 'SELECT count() FROM traces',
            compiledSQL: 'WITH 300000 AS _bucket SELECT count() FROM otel_traces',
          }),
        ],
      }),
    ]);
    expect(parts(line)[0]).toBe('└─ SELECT count() FROM traces');
    expect(line).not.toContain('otel_traces');
  });

  it('wraps a long statement over three lines, aligned under the first', () => {
    const words = Array.from({ length: 40 }, (_, i) => `col_${i}`).join(', ');
    const lines = treeLines([
      inspectable({ id: 'n', queries: [query({ sourceSQL: `SELECT ${words} FROM t` })] }),
    ]);

    // One node line + three statement lines, and nothing beyond.
    expect(lines).toHaveLength(4);
    // Continuations start under the statement, not under the connector.
    expect(
      lines.slice(2).every((line) => line.startsWith('   SELECT') || line.startsWith('   col_')),
    ).toBe(true);
    expect(lines[3]).toMatch(/…$/);
    expect(lines.every((line) => line.length <= 56 + 2 + 20)).toBe(true);
  });

  it('keeps the facts column aligned however the statement wraps', () => {
    const long = treeLines([
      inspectable({ queries: [query({ sourceSQL: `SELECT ${'a b '.repeat(40)}` })] }),
    ]);
    const short = treeLines([inspectable({ queries: [query()] })]);
    expect(long[1].indexOf('100ms')).toBe(short[1].indexOf('100ms'));
  });

  it('hard-breaks a single token too long to fit, without shifting the facts', () => {
    const lines = treeLines([
      inspectable({ queries: [query({ sourceSQL: `SELECT "${'x'.repeat(200)}"` })] }),
    ]);
    const short = treeLines([inspectable({ queries: [query()] })]);
    expect(lines).toHaveLength(4);
    expect(lines[1].indexOf('100ms')).toBe(short[1].indexOf('100ms'));
  });

  it("draws the tree's spine beside a wrapped statement that has a sibling below", () => {
    const lines = treeLines([
      inspectable({
        id: 'n',
        queries: [query({ id: 'a', sourceSQL: `SELECT ${'w '.repeat(60)}` }), query({ id: 'b' })],
      }),
    ]);
    expect(lines[2].startsWith('│  ')).toBe(true);
    expect(lines.at(-1)?.startsWith('└─ ')).toBe(true);
  });

  it('omits blocks that ran nothing, at any depth', () => {
    const lines = treeLines([
      inspectable({ id: 'empty' }),
      inspectable({
        id: 'outer',
        children: [
          inspectable({ id: 'outer/quiet' }),
          inspectable({ id: 'outer/busy', queries: [query()] }),
        ],
      }),
    ]);
    expect([lines[0], lines[1], lines[2], parts(lines[3])[0]]).toEqual([
      'outer',
      // Gap separating the blocks, carrying the branch down to the child.
      '│',
      '└─ outer/busy',
      '└─ SELECT 1',
    ]);
    expect(lines).toHaveLength(4);
  });

  it('leaves in-memory queries out — they never reached the backend', () => {
    const lines = treeLines([
      inspectable({
        id: 'log_table',
        queries: [
          query({ id: 'a' }),
          query({ id: 'b', cache: 'memory' }),
          query({ id: 'c', cache: 'memory' }),
        ],
      }),
    ]);
    expect(lines).toHaveLength(2);
    expect(parts(lines[1])[1]).toBe('100ms');
  });

  it('omits a block whose only queries were in-memory', () => {
    expect(
      treeLines([inspectable({ id: 'quiet', queries: [query({ cache: 'memory' })] })]),
    ).toEqual([]);
  });

  it('separates each block with a blank line', () => {
    const lines = treeLines([
      inspectable({ id: 'first', queries: [query()] }),
      inspectable({
        id: 'second',
        children: [inspectable({ id: 'second/inner', queries: [query()] })],
      }),
    ]);
    // A separator before every block but the first, so a block and its queries
    // read as one group.
    expect(lines.map((line) => (line.trim() === '' ? '<blank>' : parts(line)[0]))).toEqual([
      'first',
      '└─ SELECT 1',
      // Top-level blocks are separated by a true blank line; a nested one
      // carries the branch.
      '<blank>',
      'second',
      '│',
      '└─ second/inner',
      '└─ SELECT 1',
    ]);
  });

  it('keeps the tree spine on a separator nested under a branch', () => {
    const lines = treeLines([
      inspectable({
        id: 'root',
        children: [
          inspectable({
            id: 'root/a',
            children: [
              inspectable({ id: 'root/a/x', queries: [query()] }),
              inspectable({ id: 'root/a/y', queries: [query()] }),
            ],
          }),
        ],
      }),
    ]);
    // The gap before each nested block sits inside a branch, so it carries the
    // connector down rather than breaking it.
    const gapBefore = (id: string) => lines[lines.findIndex((l) => l.includes(id)) - 1];
    expect([gapBefore('root/a'), gapBefore('root/a/y')]).toEqual(['│', '   │']);
  });

  it('keeps a block that only recorded an error, and shows the error', () => {
    expect(
      treeLines([
        inspectable({
          id: 'broken',
          errors: [{ id: 'e1', name: 'RuntimeError', message: 'boom\nwith detail', queryIds: [] }],
        }),
      ]),
    ).toEqual(['broken', '└─ ✘ RuntimeError: boom']);
  });

  it('puts a block’s errors after its queries, so the failure is the last line', () => {
    expect(
      treeLines([
        inspectable({
          id: 'log_table',
          queries: [query({ status: 'error' })],
          errors: [
            { id: 'e1', name: 'Error', message: 'Unknown identifier', queryIds: ['span-1'] },
          ],
        }),
      ]).map((line) => line.replace(/\s{2,}.*/, '')),
    ).toEqual(['log_table', '├─ └─ SELECT 1'.replace('└─ ', ''), '└─ ✘ Error: Unknown identifier']);
  });

  it('is empty when nothing ran at all', () => {
    expect(treeLines([])).toEqual([]);
  });
});

describe('previewLines', () => {
  it('aligns the columns so the values read as a table', () => {
    expect(
      previewLines({
        columns: ['Service', 'n'],
        rows: [
          ['frontend', '41,203'],
          ['checkout-service', '910'],
        ],
        pagination: null,
      }),
    ).toEqual(['Service           n', 'frontend          41,203', 'checkout-service  910']);
  });

  it('says which page it showed, so the first page cannot read as the whole result', () => {
    const lines = previewLines({ columns: ['n'], rows: [['1']], pagination: 'rows 1–10 of 70' });
    expect(lines.at(-1)).toBe('… rows 1–10 of 70');
  });

  it('says so when the query returned nothing', () => {
    expect(previewLines({ columns: ['n'], rows: [], pagination: null })).toEqual([
      'n',
      '(no rows)',
    ]);
  });

  it('handles a ragged row without dropping the line', () => {
    expect(previewLines({ columns: ['a', 'b'], rows: [['1']], pagination: null })).toEqual([
      'a  b',
      '1',
    ]);
  });
});
