import { describe, expect, it } from 'vitest';
import { createClickHouseAutocompletionProvider } from './complete.ts';

/**
 * Property-based / fuzz tests.
 *
 * Each test asserts an invariant of `classify` that should hold for ANY
 * input: well-formed, malformed, truncated, or pathological. These don't
 * check that the classifier picked the *right* suggestions — only that it
 * stays within its contract and never crashes.
 *
 * Strong robustness signal: when adding a new state or section, run the
 * fuzz suite first to catch regressions before extending the corpus.
 */

const provider = createClickHouseAutocompletionProvider();

/** Realistic and edge-case SQL fragments to truncate. */
const SEED_QUERIES = [
  'SELECT 1',
  'SELECT id, name FROM users',
  'SELECT u.id, u.name FROM users u JOIN orders o ON u.id = o.user_id WHERE u.active = 1',
  'WITH cte AS (SELECT id FROM users) SELECT * FROM cte',
  'WITH a AS (SELECT 1), b AS (SELECT 2 FROM a) SELECT * FROM a JOIN b ON a.x = b.y',
  'SELECT count(*), avg(price), max(ts) FROM orders GROUP BY user_id HAVING count(*) > 10 ORDER BY count(*) DESC LIMIT 100',
  "SELECT * FROM users WHERE name = 'alice' AND age BETWEEN 20 AND 30 AND email LIKE '%@example.com'",
  "SELECT toString(id), JSONExtract(payload, 'event'), arrayJoin(tags) FROM events",
  'SELECT * FROM (SELECT id, name FROM users WHERE id IN (1,2,3)) t WHERE t.id > 0',
  'SELECT * FROM numbers(100) WHERE number % 2 = 0',
  'CREATE TABLE foo (a UInt32, b String) ENGINE = MergeTree() ORDER BY a',
  "INSERT INTO foo (a, b) VALUES (1, 'x'), (2, 'y')",
  'SELECT * FROM users SETTINGS max_block_size = 1000, optimize_read_in_order = 1',
  "SELECT * FROM cluster('c1', default, users)",
  // Pathological / malformed
  '',
  '   ',
  '(((',
  ')))',
  'SELECT (',
  'SELECT id FROM',
  'SELECT id FROM ',
  'WITH WITH WITH',
  ',',
  '.',
  '. .',
  'SELECT . FROM',
  'é é',
  '/* hello */ SELECT',
  '-- comment\nSELECT 1',
];

interface FuzzCase {
  sql: string;
  position: number;
}

/**
 * Generate every prefix length for every seed query, plus the cursor at
 * every byte position inside each full seed.
 *
 * That's ~thousands of cases — vitest is fast enough to handle them as one
 * test that loops internally. Avoids the per-case overhead of `it.each`.
 */
function generateCases(): FuzzCase[] {
  const cases: FuzzCase[] = [];
  for (const sql of SEED_QUERIES) {
    // Every truncation length, cursor at end of truncation.
    for (let n = 0; n <= sql.length; n++) {
      cases.push({ sql: sql.slice(0, n), position: n });
    }
    // Cursor at every position inside the full query.
    for (let pos = 0; pos <= sql.length; pos++) {
      cases.push({ sql, position: pos });
    }
  }
  return cases;
}

describe('classify — invariants', () => {
  const cases = generateCases();

  it(`never throws across ${cases.length} fuzzed inputs`, () => {
    const failures: Array<{ case: FuzzCase; error: unknown }> = [];
    for (const c of cases) {
      try {
        provider.classify(c.sql, c.position);
      } catch (error) {
        failures.push({ case: c, error });
      }
    }
    expect(failures, `${failures.length} cases threw`).toEqual([]);
  });

  it('returns valid ranges and non-empty `suggest`', () => {
    const violations: Array<{ case: FuzzCase; reason: string }> = [];
    for (const c of cases) {
      const ctx = provider.classify(c.sql, c.position);
      if (ctx.suggest.length === 0) {
        violations.push({ case: c, reason: 'empty suggest' });
      }
      if (ctx.range.start < 0 || ctx.range.end > c.sql.length) {
        violations.push({ case: c, reason: 'range out of bounds' });
      }
      if (ctx.range.start > ctx.range.end) {
        violations.push({ case: c, reason: 'range start > end' });
      }
      if (ctx.range.start > c.position || ctx.range.end < c.position) {
        violations.push({ case: c, reason: 'range does not contain cursor' });
      }
      if (!c.sql.startsWith(ctx.prefix, ctx.range.start)) {
        violations.push({ case: c, reason: 'prefix does not match range slice' });
      }
    }
    expect(violations, `${violations.length} invariant violations`).toEqual([]);
  });

  it('out-of-range positions clamp without crashing', () => {
    for (const sql of SEED_QUERIES) {
      provider.classify(sql, -1);
      provider.classify(sql, sql.length);
      provider.classify(sql, sql.length + 100);
      provider.classify(sql, Number.MAX_SAFE_INTEGER);
    }
  });

  it('idempotent: classifying the same input twice yields equal results', () => {
    for (const c of cases.slice(0, 200)) {
      const a = provider.classify(c.sql, c.position);
      const b = provider.classify(c.sql, c.position);
      expect(a).toEqual(b);
    }
  });
});
