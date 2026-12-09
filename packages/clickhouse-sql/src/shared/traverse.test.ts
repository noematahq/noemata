import { describe, expect, it } from 'vitest';
import type { ClickHouseNode } from './ast.ts';
import { kindOf } from './ast.ts';
import { SQLParseError } from './parse_error.ts';
import { parse, parseExpression } from './parser.ts';
import { print } from './print.ts';
import { noemataStatements } from './testing/fixtures.ts';
import { forEachChild, transform, walk } from './traverse.ts';

/** Parser spans contain their child spans; this test checks that `walk` visits each node once. */
function checkTree(root: ClickHouseNode): { nodes: number; kinds: Set<string> } {
  const seen = new Set<ClickHouseNode>();
  const kinds = new Set<string>();
  walk(root, (node) => {
    expect(seen.has(node)).toBe(false);
    seen.add(node);
    kinds.add(kindOf(node));
    expect(node.span).toBeDefined();
    const [start, end] = node.span!;
    expect(start).toBeLessThanOrEqual(end);
    forEachChild(node, (child) => {
      expect(child.span![0]).toBeGreaterThanOrEqual(start);
      expect(child.span![1]).toBeLessThanOrEqual(end);
    });
  });
  return { nodes: seen.size, kinds };
}

describe('walk', () => {
  it('reaches every node of every statement Noemata generates exactly once', () => {
    let nodes = 0;
    const kinds = new Set<string>();
    for (const sql of noemataStatements()) {
      try {
        const result = checkTree(parse(sql));
        nodes += result.nodes;
        result.kinds.forEach((kind) => kinds.add(kind));
      } catch (error) {
        if (!SQLParseError.is(error)) {
          throw error;
        }
      }
    }
    expect(nodes).toBeGreaterThan(20_000);
    expect([...kinds].sort()).toEqual([
      'aliased',
      'array',
      'array_join',
      'between',
      'bool',
      'call',
      'case',
      'cast',
      'columns',
      'derived',
      'extract',
      'identifier',
      'interval',
      'join',
      'lambda',
      'null',
      'number',
      'param',
      'select',
      'set_operation',
      'star',
      'string',
      'subquery',
      'table',
      'table_function',
      'tuple',
    ]);
  });

  it('reaches the children of every clause and every expression kind', () => {
    const sql =
      "WITH 1 AS one, c AS (SELECT 2) SELECT DISTINCT ON (d) a, b AS bee, CASE x WHEN 1 THEN 2 ELSE 3 END, CAST(y AS Int8), INTERVAL 1 DAY, EXTRACT(YEAR FROM z), q BETWEEN 1 AND 2, (SELECT 3), [4], (5, 6), * EXCEPT (e) REPLACE (7 AS f) APPLY (x -> x), COLUMNS('g'), EXISTS (SELECT 8), f(DISTINCT h) FILTER (WHERE i) OVER (PARTITION BY j ORDER BY k ROWS BETWEEN 1 PRECEDING AND 2 FOLLOWING), {p:String}, NULL, true, r[1] FROM (SELECT 9) AS s FINAL SAMPLE 1 OFFSET 2 ARRAY JOIN t LEFT JOIN numbers(10) AS n ON u = v, w PREWHERE aa WHERE bb GROUP BY GROUPING SETS ((cc), ()) HAVING dd WINDOW ww AS (ORDER BY ee) QUALIFY ff ORDER BY gg WITH FILL FROM 1 TO 2 STEP 3 STALENESS 4 INTERPOLATE (hh AS ii) LIMIT 1, 2 BY jj LIMIT 3, 4 SETTINGS kk = 1, ll = {'m': 'n'} INTO OUTFILE 'o' COMPRESSION 'p' LEVEL 1 FORMAT Q SETTINGS rr = 2 UNION ALL SELECT ss";
    const { kinds } = checkTree(parse(sql));
    expect(kinds.size).toBe(27);
  });

  it('stops descending when the visitor returns false', () => {
    const seen: string[] = [];
    walk(parseExpression('a + (SELECT b FROM t)'), (node) => {
      seen.push(kindOf(node));
      return kindOf(node) !== 'subquery';
    });
    expect(seen).toEqual(['call', 'identifier', 'subquery']);
  });
});

describe('transform', () => {
  it('replaces nodes bottom-up and shares untouched subtrees', () => {
    const ast = parse('SELECT a, b FROM t WHERE a = 1 AND b = 2');
    const rewritten = transform(ast, (node) =>
      'identifier' in node && node.identifier.parts[0] === 'a'
        ? { identifier: { parts: ['renamed'] } }
        : node,
    );
    expect(print(rewritten)).toBe('SELECT renamed, b FROM t WHERE renamed = 1 AND b = 2');
    expect(print(ast)).toBe('SELECT a, b FROM t WHERE a = 1 AND b = 2');
    if (!('select' in ast) || !('select' in rewritten)) {
      throw new Error('expected selects');
    }
    expect(rewritten.select.items[1]).toBe(ast.select.items[1]);
    expect(rewritten.select.from).toBe(ast.select.from);
    expect(rewritten.select.where).not.toBe(ast.select.where);
  });

  it('returns the same node when nothing changes', () => {
    const ast = parse('SELECT a FROM t JOIN u ON a = b ORDER BY a LIMIT 1');
    expect(transform(ast, (node) => node)).toBe(ast);
  });

  it('lets a consumer splice a predicate into a select', () => {
    const ast = parse('SELECT * FROM t WHERE a = 1 OR b = 2 LIMIT 10');
    const predicate = parseExpression("tenant = 'x'");
    const fused = transform(ast, (node) => {
      if (!('select' in node) || node.select.where === undefined) {
        return node;
      }
      return {
        select: {
          ...node.select,
          where: { call: { name: 'and', args: [predicate, node.select.where], operator: true } },
        },
      };
    });
    expect(print(fused)).toBe("SELECT * FROM t WHERE tenant = 'x' AND (a = 1 OR b = 2) LIMIT 10");
  });
});
