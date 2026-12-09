import { afterEach, describe, expect, it } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  formatNodeAccountingReport,
  NodeCounts,
  serializeNodeAccountingReport,
  type NodeAccountingReport,
  type NodeConstructionCount,
} from './node_accounting.ts';
import { invocationRoot } from './testing/invocation_root.ts';
import { q } from './query_node.ts';
import { rewriteExpression } from './compile/rewrite_expression.ts';
import { TestObjectNode } from './testing/test_object_node.ts';

const TEST_FILE = 'packages/sql/src/shared/node_accounting.test.ts';

/**
 * `report` with one line per row. A site in this file is written as its line
 * offset from the first site in this file.
 */
function serialize(report: NodeAccountingReport) {
  const counts = (row: NodeConstructionCount) =>
    `${row.kind} ${row.path} constructions=${row.constructions} distinct=${row.distinct} repeats=${row.repeats} unkeyed=${row.unkeyed}`;
  const lineIn = (site: string) =>
    site.startsWith(`${TEST_FILE}:`) ? Number(site.slice(TEST_FILE.length + 1)) : undefined;
  const first = Math.min(...report.sites.map((row) => lineIn(row.site) ?? Infinity));
  return {
    summary: report.summary,
    totals: report.totals.map(counts),
    sites: report.sites.map((row) => {
      const line = lineIn(row.site);
      return `${line === undefined ? row.site : `+${line - first}`} ${counts(row)}`;
    }),
    ast: report.ast,
    parses: report.parses,
    parseSites: report.parseSites,
  };
}

describe('node accounting', () => {
  afterEach(() => {
    disableNodeAccounting();
  });

  it('records constructions by kind, path, site, and repeated exact key', () => {
    const limit = Error.stackTraceLimit;
    const accounting = enableNodeAccounting();
    // Unique names and values keep nodes that other tests cached out of the counts.
    q.cached.call('accounting_cached', [q.cached.ident('accounting_a')]);
    q.cached.call('accounting_cached', [q.cached.ident('accounting_a')]);
    q.uncached.call('accounting_uncached', [q.uncached.ident('accounting_b')]);
    q.uncached.call('accounting_uncached', [q.uncached.ident('accounting_b')]);
    q.cached.call('accounting_bypass', [q.uncached.ident('accounting_c')]);
    const template = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('accounting_template', [value]),
    );
    invocationRoot(template.bind({ value: q.uncached.number(48_731) }));
    q.cached.syntax.expression('accounting_text + 1');
    new TestObjectNode('accounting_object', {});
    const report = accounting.report();
    disableNodeAccounting();

    expect(Error.stackTraceLimit).toBe(limit);
    expect(serialize(report)).toEqual({
      summary: { constructions: 15, distinct: 12, repeats: 2, unkeyed: 1 },
      totals: [
        'function_call uncached constructions=4 distinct=3 repeats=1 unkeyed=0',
        'identifier uncached constructions=3 distinct=2 repeats=1 unkeyed=0',
        'accounting_object uncached constructions=1 distinct=0 repeats=0 unkeyed=1',
        'function_call bypass constructions=1 distinct=1 repeats=0 unkeyed=0',
        'function_call cached constructions=1 distinct=1 repeats=0 unkeyed=0',
        'identifier text constructions=1 distinct=1 repeats=0 unkeyed=0',
        'invocation uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        'literal uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        'slot uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        'syntax adopted constructions=1 distinct=1 repeats=0 unkeyed=0',
      ],
      sites: [
        '+0 function_call cached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+0 identifier text constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+2 function_call uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+2 identifier uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+3 function_call uncached constructions=1 distinct=1 repeats=1 unkeyed=0',
        '+3 identifier uncached constructions=1 distinct=1 repeats=1 unkeyed=0',
        '+4 function_call bypass constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+4 identifier uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+5 slot uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+6 function_call uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+8 function_call uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+8 invocation uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+8 literal uncached constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+9 syntax adopted constructions=1 distinct=1 repeats=0 unkeyed=0',
        '+10 accounting_object uncached constructions=1 distinct=0 repeats=0 unkeyed=1',
      ],
      ast: [],
      parses: [],
      parseSites: [],
    });
  });

  it('records kept reads by class, method, receiving node, and site', () => {
    /** A node whose `read` records a computed call the first time and a kept call after it. */
    class AccountingReader extends TestObjectNode<'accounting_reader', null> {
      #read = false;
      constructor() {
        super('accounting_reader', null);
      }
      read(): void {
        this.recordCall('read', this.#read);
        this.#read = true;
      }
    }
    const first = new AccountingReader();
    const second = new AccountingReader();
    const accounting = enableNodeAccounting();
    for (const node of [first, first, second]) {
      node.read();
    }
    first.read();
    const report = accounting.report();
    disableNodeAccounting();

    const counts = {
      className: 'AccountingReader',
      method: 'read',
    };
    expect(report.methods).toEqual([{ ...counts, calls: 4, distinct: 2, repeats: 2, computed: 2 }]);
    const sites = report.methodSites.map(({ site, ...row }) => ({
      site: site.startsWith(`${TEST_FILE}:`),
      ...row,
    }));
    expect(sites).toEqual([
      { site: true, ...counts, calls: 4, distinct: 2, repeats: 2, computed: 2 },
    ]);
  });

  it('records the caller of an object node constructor as its site', () => {
    class AccountingObject extends TestObjectNode<'accounting_subclass', null> {
      constructor() {
        super('accounting_subclass', null);
      }
    }
    const accounting = enableNodeAccounting();
    new AccountingObject();
    new AccountingObject();
    const report = accounting.report();
    disableNodeAccounting();
    // Each construction is attributed to its own line, not to the subclass constructor.
    expect(serialize(report).sites).toEqual([
      '+0 accounting_subclass uncached constructions=1 distinct=0 repeats=0 unkeyed=1',
      '+1 accounting_subclass uncached constructions=1 distinct=0 repeats=0 unkeyed=1',
    ]);
  });

  it('counts constructions, lookups, traversals, and rewrites without sites', () => {
    // A cached literal makes the literal cache exist, so the uncached literal
    // below probes it whichever test files ran before in this worker.
    q.cached.number('123456789');
    const counts = new NodeCounts();
    enableNodeAccounting(counts);
    const name = q.cached.ident('accounting_counts');
    q.cached.ident('accounting_counts');
    const call = q.uncached.call('accounting_counts_call', [name, q.uncached.number('987654321')]);
    const rewritten = rewriteExpression(call, () => undefined);
    disableNodeAccounting();
    expect(rewritten).toBe(call);
    const { constructions, lookups, traversals, rewrites } = counts.counts();
    expect({ constructions, lookups }).toEqual({
      constructions: [
        { kind: 'function_call', path: 'uncached', constructions: 1 },
        { kind: 'identifier', path: 'text', constructions: 1 },
        { kind: 'literal', path: 'uncached', constructions: 1 },
      ],
      lookups: [
        { source: 'probe', outcome: 'bypass', lookups: 1 },
        { source: 'probe', outcome: 'miss', lookups: 1 },
        { source: 'text', outcome: 'hit', lookups: 1 },
        { source: 'text', outcome: 'miss', lookups: 1 },
      ],
    });
    expect({ traversals, rewrites }).toEqual({
      traversals: [{ pass: expect.stringContaining(TEST_FILE), traversals: 1, visited: 3 }],
      rewrites: [{ pass: expect.stringContaining(TEST_FILE), rewrites: 1, unchanged: 1 }],
    });
  });

  it('records nothing while disabled', () => {
    const accounting = enableNodeAccounting();
    disableNodeAccounting();
    q.uncached.call('accounting_disabled', [q.uncached.ident('accounting_d')]);
    expect(accounting.report()).toEqual({
      summary: { constructions: 0, distinct: 0, repeats: 0, unkeyed: 0 },
      totals: [],
      sites: [],
      ast: [],
      parses: [],
      parseSites: [],
      decodes: [],
      methods: [],
      methodSites: [],
      lookups: [],
      traversals: [],
      rewrites: [],
    });
  });

  it('formats and serializes a report', () => {
    const method = {
      className: 'QueryRawNode',
      method: 'rawStatement',
      calls: 6,
      distinct: 2,
      repeats: 4,
      computed: 2,
    };
    const report: NodeAccountingReport = {
      summary: { constructions: 3, distinct: 2, repeats: 1, unkeyed: 0 },
      totals: [
        { kind: 'identifier', path: 'text', constructions: 3, distinct: 2, repeats: 1, unkeyed: 0 },
      ],
      sites: [
        {
          site: 'packages/frames/src/a.ts:12',
          kind: 'identifier',
          path: 'text',
          constructions: 3,
          distinct: 2,
          repeats: 1,
          unkeyed: 0,
        },
      ],
      ast: [{ kind: 'identifier', constructions: 4 }],
      parses: [{ position: 'expression', parses: 2, repeats: 1 }],
      parseSites: [
        {
          site: 'packages/frames/src/b.ts:7',
          caller: 'packages/clickhouse-sql/src/shared/dialect.ts:40',
          position: 'expression',
          parses: 2,
          distinct: 1,
          repeats: 1,
        },
      ],
      decodes: [{ position: 'expression', decodes: 1 }],
      methods: [method],
      methodSites: [{ site: 'packages/frames/src/d.ts:9', ...method }],
      lookups: [{ source: 'probe', outcome: 'hit', lookups: 3 }],
      traversals: [{ pass: 'freePlaceholders', traversals: 2, visited: 9 }],
      rewrites: [{ pass: 'packages/frames/src/e.ts:4', rewrites: 5, unchanged: 4 }],
    };
    expect(JSON.parse(serializeNodeAccountingReport(report))).toEqual(report);
    expect(formatNodeAccountingReport(report, 10)).toMatchInlineSnapshot(`
      "Query nodes: 3 constructions, 2 distinct exact keys, 1 repeats, 0 unkeyed

      kind        path  constructions  distinct  repeats  unkeyed
      identifier  text              3         2        1        0

      Sites (1 of 1):
      site                         kind        path  constructions  distinct  repeats  unkeyed
      packages/frames/src/a.ts:12  identifier  text              3         2        1        0

      ClickHouse AST nodes built by the parser:
      kind        constructions
      identifier              4

      Parses:
      position    parses  repeats
      expression       2        1

      Parse sites (1 of 1):
      site                        caller                                            position    parses  distinct  repeats
      packages/frames/src/b.ts:7  packages/clickhouse-sql/src/shared/dialect.ts:40  expression       2         1        1

      Decoded syntax trees:
      position    decodes
      expression        1

      Node cache lookups:
      source  outcome  lookups
      probe   hit            3

      Traversals:
      pass              traversals  visited
      freePlaceholders           2        9

      Rewrites:
      pass                        rewrites  unchanged
      packages/frames/src/e.ts:4         5          4

      Node method calls:
      class         method        calls  distinct  repeats  computed
      QueryRawNode  rawStatement      6         2        4         2

      Node method sites (1 of 1):
      site                        class         method        calls  distinct  repeats  computed
      packages/frames/src/d.ts:9  QueryRawNode  rawStatement      6         2        4         2
      "
    `);
  });
});
