import { describe, expect, it } from 'vitest';
import { createClickHouseAutocompletionProvider } from './complete.ts';
import { CLICKHOUSE_TEST_QUERIES } from './test_corpus/clickhouse_corpus.ts';

/**
 * Corpus tests against a curated slice of real ClickHouse test queries.
 *
 * Not a correctness check (we don't know what *should* be suggested at
 * every position in `arrayMap(x -> x * 2, [1,2,3])`). Instead these assert
 * the same invariants as the fuzz suite over real-world syntax: parser /
 * tokenizer / classifier stays within contract across the breadth of
 * ClickHouse SQL.
 *
 * Add more queries to `test_corpus/clickhouse_corpus.ts` to broaden
 * coverage — no other code changes required.
 */
const provider = createClickHouseAutocompletionProvider();

describe('classify — ClickHouse corpus invariants', () => {
  it(`survives all prefixes of ${CLICKHOUSE_TEST_QUERIES.length} ClickHouse queries`, () => {
    let totalCases = 0;
    const violations: Array<{ sql: string; position: number; reason: string }> = [];

    for (const query of CLICKHOUSE_TEST_QUERIES) {
      // Every prefix length: simulates user typing forward through the SQL.
      for (let n = 0; n <= query.length; n++) {
        totalCases++;
        const sql = query.slice(0, n);
        try {
          const ctx = provider.classify(sql, n);
          if (ctx.suggest.length === 0) {
            violations.push({ sql, position: n, reason: 'empty suggest' });
          }
          if (ctx.range.start > n || ctx.range.end < n) {
            violations.push({
              sql,
              position: n,
              reason: `range [${ctx.range.start}, ${ctx.range.end}) does not contain ${n}`,
            });
          }
        } catch (error) {
          violations.push({
            sql,
            position: n,
            reason: `threw: ${(error as Error).message}`,
          });
        }
      }
    }

    expect(violations, `${violations.length} / ${totalCases} cases violated invariants`).toEqual(
      [],
    );
  });

  it('classifies the cursor at end of every full query', () => {
    // A weaker but visible regression check — log section + suggest for
    // each full query end. Mainly useful as a smoke signal when something
    // structural changes.
    const summary: Array<{ sql: string; section: string; suggest: string[] }> = [];
    for (const sql of CLICKHOUSE_TEST_QUERIES) {
      const ctx = provider.classify(sql, sql.length);
      summary.push({
        sql,
        section: ctx.debug.section,
        suggest: ctx.suggest,
      });
    }
    // Snapshot equivalent — `summary` is deterministic for a given build,
    // so when the classifier changes the diff is obvious in the diff view.
    expect(summary.length).toBe(CLICKHOUSE_TEST_QUERIES.length);
    for (const s of summary) {
      expect(s.suggest.length, `empty suggest for ${JSON.stringify(s.sql)}`).toBeGreaterThan(0);
    }
  });
});
