import { describe, expect, it } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { q, type QueryBuilder, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_CANONICAL_RULES } from './canonical_rules.ts';
import { columnSelection } from './column_selection.ts';
import { clickhouseDialect } from './dialect.ts';

/** The parses and the decodes of syntax trees that `run` records. Each test uses texts no other test reads. */
function readsOf(run: () => void): { parses: number; decodes: number } {
  const accounting = enableNodeAccounting();
  try {
    run();
    const report = accounting.report();
    return {
      parses: report.parses.reduce((sum, row) => sum + row.parses, 0),
      decodes: report.decodes.reduce((sum, row) => sum + row.decodes, 0),
    };
  } finally {
    disableNodeAccounting();
  }
}

/** The spelling of `node` as a comparable value: its kind, and its text when it stays text. */
function spelled(node: QueryExpressionNode): string {
  const spelling = CLICKHOUSE_CANONICAL_RULES.spelling(node) as QueryExpressionNode;
  return spelling.kind === 'syntax' ? `text ${spelling.text}` : spelling.kind;
}

describe('readers of a text leaf', () => {
  it('selects columns from the kept fragment without a decode', () => {
    const names = ['alpha', 'beta', 'alps'];
    const selection = (build: QueryBuilder, sql: string) => {
      const selected = columnSelection(build.syntax.expression(sql), names);
      return selected === undefined
        ? undefined
        : { matches: selected.matches, expression: selected.expression?.kind };
    };
    const results: Record<string, unknown> = {};
    const reads = (build: QueryBuilder, tag: string) =>
      readsOf(() => {
        for (let call = 0; call < 2; call++) {
          results[`${tag} pattern`] = selection(build, `COLUMNS('^al') /* ${tag} */`);
          results[`${tag} names`] = selection(build, `COLUMNS(alpha, beta) /* ${tag} */`);
          results[`${tag} qualified`] = selection(build, `t.COLUMNS('^al') /* ${tag} */`);
          results[`${tag} other`] = selection(build, `alpha + 1 /* ${tag} */`);
          results[`${tag} unparsed`] = selection(build, `COLUMNS( /* ${tag} */`);
        }
      });
    const { cached } = q.table();
    expect({
      interned: reads(cached, 'interned'),
      uncached: reads(q.uncached, 'uncached'),
    }).toEqual({
      // The one parse of each text keeps its fragment or its failure.
      interned: { parses: 5, decodes: 0 },
      // An uncached leaf has a syntax of its own for each call, which keeps nothing.
      uncached: { parses: 10, decodes: 0 },
    });
    const expected = {
      pattern: { matches: ['alpha', 'alps'], expression: 'syntax' },
      names: undefined,
      qualified: undefined,
      other: undefined,
      unparsed: undefined,
    };
    expect(results).toEqual(
      Object.fromEntries(
        ['interned', 'uncached'].flatMap((tag) =>
          Object.entries(expected).map(([key, value]) => [`${tag} ${key}`, value]),
        ),
      ),
    );
  });

  it('spells a leaf from its reading and its kept fragment, and decodes only for a leaf with values', () => {
    const { cached } = q.table();
    const spellings: Record<string, string> = {};
    const reads = (
      build: QueryBuilder,
      tag: string,
      sql: string,
      values?: Record<string, unknown>,
    ) =>
      readsOf(() => {
        for (let call = 0; call < 3; call++) {
          spellings[tag] = spelled(
            build.syntax.expression(values === undefined ? sql : { sql, parameters: values }),
          );
        }
      });
    expect({
      reduced: reads(cached, 'reduced', 'syntax_readers_a  +  1'),
      text: reads(cached, 'text', 'syntax_readers_x  ->  syntax_readers_x+1'),
      unparsed: reads(cached, 'unparsed', 'syntax_readers_a +'),
      values: reads(cached, 'values', 'syntax_readers_b  >  {n:Int64}', { n: 1 }),
      uncachedText: reads(q.uncached, 'uncachedText', 'syntax_readers_y  ->  syntax_readers_y+1'),
    }).toEqual({
      // The reading reduces the one parse, and later calls read it.
      reduced: { parses: 1, decodes: 0 },
      // A leaf that stays text prints the fragment that the parse kept.
      text: { parses: 1, decodes: 0 },
      unparsed: { parses: 1, decodes: 0 },
      // A reduction with values reads a tree: the parser's at the first call, and a decoded one after.
      values: { parses: 1, decodes: 2 },
      // Each uncached leaf is a syntax of its own, which keeps nothing: one parse serves its reduction and its print.
      uncachedText: { parses: 3, decodes: 0 },
    });
    expect(spellings).toEqual({
      reduced: 'binary',
      text: 'text syntax_readers_x -> syntax_readers_x + 1',
      unparsed: 'text syntax_readers_a +',
      values: 'binary',
      uncachedText: 'text syntax_readers_y -> syntax_readers_y + 1',
    });
  });

  it('parses a syntax once and decodes once when both its reading and its facts are read', () => {
    const { cached } = q.table();
    const leaf = (sql: string) => cached.syntax.expression(sql);
    const facts = (sql: string) => {
      const read = clickhouseDialect.textFacts(leaf(sql));
      return read === undefined ? undefined : [[...read.names].sort(), [...(read.free ?? [])]];
    };
    const reading = (sql: string) => {
      const read = clickhouseDialect.readSyntax(leaf(sql).body.syntax);
      return 'node' in read ? read.node.kind : 'unreadable';
    };
    const out: Record<string, unknown> = {};
    expect({
      readingOnly: readsOf(() => {
        out.readingOnly = [reading('facts_order_a + 1'), reading('facts_order_a + 1')];
        clickhouseDialect.render(leaf('facts_order_a + 1'));
      }),
      readingThenFacts: readsOf(() => {
        out.readingFirst = [reading('facts_order_b + 2'), facts('facts_order_b + 2')];
        facts('facts_order_b + 2');
        clickhouseDialect.render(leaf('facts_order_b + 2'));
      }),
      factsThenReading: readsOf(() => {
        out.factsFirst = [facts('facts_order_c + 3'), reading('facts_order_c + 3')];
        reading('facts_order_c + 3');
        facts('facts_order_c + 3');
      }),
      unparsed: readsOf(() => {
        out.unparsed = [reading('facts_order_d +'), facts('facts_order_d +')?.[1]];
      }),
    }).toEqual({
      // The reading reduces the parser's tree; a render reads the fragment.
      readingOnly: { parses: 1, decodes: 0 },
      // Whichever reader comes second decodes the fragment once, and both results are kept.
      readingThenFacts: { parses: 1, decodes: 1 },
      factsThenReading: { parses: 1, decodes: 1 },
      // A failure is kept as the reading, and the facts of the text need no tree.
      unparsed: { parses: 1, decodes: 0 },
    });
    expect(out).toEqual({
      readingOnly: ['binary', 'binary'],
      readingFirst: ['binary', [['+', '2', 'facts_order_b'], ['facts_order_b']]],
      factsFirst: [[['+', '3', 'facts_order_c'], ['facts_order_c']], 'binary'],
      unparsed: ['unreadable', []],
    });
  });
});
