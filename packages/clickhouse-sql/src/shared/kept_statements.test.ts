import { describe, expect, it } from 'vitest';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { KeptASTStatement } from '@noemata/sql/ast/kept_ast.ts';
import type { ComposedStatement } from '@noemata/sql/composed_statement.ts';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { KeptStatement } from '@noemata/sql/kept_statement.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { QueryInterningTableDisposedError } from '@noemata/sql/query_interning_table_errors.ts';
import { q, type QueryBuilder, type QueryNode } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

/** `SELECT a, lower(b) FROM t WHERE c = {c:String}`, built with `b`. */
const statement = (b: QueryBuilder) =>
  b.select({
    items: [b.selectItem(b.ident('a')), b.selectItem(b.syntax.expression('lower(b)'))],
    from: b.ident('t'),
    where: b.binary(b.ident('c'), { equal: {} }, b.placeholder('c', 'string')),
  });

/** Composes `node` in a region of a run, keeps it in `table`, and releases the region. */
function keep(table: QueryInterningTable, node: QueryNode): KeptStatement {
  const run = ASTRegion.create(false);
  try {
    using composed = clickhouseDialect.ast(node, {
      region: run,
      levels: false,
      parameters: undefined,
      interning: table,
    });
    return table.keepStatement(composed, node);
  } finally {
    run[Symbol.dispose]();
  }
}

/** A prepared statement's part in a release: it marks its tree and the source tree of the statement it shares. */
class Holder implements KeptASTStatement, InternedHolder {
  readonly table: QueryInterningTable;
  readonly kept: KeptStatement;
  readonly node: QueryNode;
  keptIndex = -1;
  #marked = 0;

  constructor(table: QueryInterningTable, kept: KeptStatement, node: QueryNode) {
    this.table = table;
    this.kept = kept;
    this.node = node;
  }

  markInterned(mark: InternedMark): void {
    this.#marked = mark.epoch;
    mark.node(this.node);
    mark.node(this.kept.source);
  }

  markedIn(mark: InternedMark): boolean {
    return this.#marked === mark.epoch;
  }

  dropAST(): readonly ASTFragment[] {
    return this.table.releaseStatement(this.kept);
  }
}

describe('QueryInterningTable.keepStatement', () => {
  it('copies a statement once and shares it with every statement of its root hash', () => {
    const table = q.table();
    const first = keep(table, statement(table.cached));
    const region = table.astRegion!;
    const point = region.writePoint;
    const bytes = region.bytes;
    // An uncached tree of the same structure writes everything inline, and has the same hash.
    const second = keep(table, statement(q.uncached));
    const sql = clickhouseDialect.print(second.composed(['x'])).sql;
    expect({
      shared: first === second,
      users: first.users,
      writePoint: region.writePoint === point,
      bytes: region.bytes === bytes,
      root: first.root.region === region,
      // The root binding over the tree root; the nodes keep their own fragments.
      fragments: first.fragments.length,
      regions: first.regions[0] === region,
      sql,
    }).toEqual({
      shared: true,
      users: 2,
      writePoint: true,
      bytes: true,
      root: true,
      fragments: 2,
      regions: true,
      sql: 'SELECT a, lower(b) FROM t WHERE c = {qp0:String}',
    });
    table[Symbol.dispose]();
  });

  it('keeps the source tree of a shared statement through a release that reaches only another user', () => {
    const table = q.table();
    const cached = statement(table.cached);
    const uncached = statement(q.uncached);
    const kept = keep(table, cached);
    keep(table, uncached);
    const source = new Holder(table, kept, cached);
    const other = new Holder(table, kept, uncached);
    table.keepStatementAST(source);
    table.keepStatementAST(other);
    const before = clickhouseDialect.print(kept.composed(['x'])).sql;
    const mark = table.mark();
    mark.holder(other);
    const released = table.release(mark);
    const after = clickhouseDialect.print(kept.composed(['x'])).sql;
    // A release that reaches no user drops the statement.
    const region = table.astRegion!;
    const live = region.live(region.chunkAt(kept.root.offset).index);
    const last = table.release(table.mark());
    expect({
      released,
      users: kept.users,
      text: after === before,
      dropped: region.live(region.chunkAt(kept.root.offset).index) < live,
      last: last > 0,
    }).toEqual({ released: 0, users: 0, text: true, dropped: true, last: true });
    table[Symbol.dispose]();
  });

  it('keeps nothing and writes nothing when a copy fails, and keeps the statement on the next call', () => {
    const table = q.table();
    const region = table.astWriter.region;
    const run = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(statement(q.uncached), {
      region: run,
      levels: false,
      parameters: undefined,
      interning: table,
    });
    // The list lacks the tree root that the root binding references.
    const broken: ComposedStatement = {
      statement: composed.statement,
      statementShaped: composed.statementShaped,
      levels: composed.levels,
      outside: composed.outside,
      holes: composed.holes,
      tables: composed.tables,
      written: [composed.statement.root],
      reopen: () => composed.reopen(),
      [Symbol.dispose]: () => {},
    };
    const point = region.writePoint;
    expect(() => table.keepStatement(broken, statement(q.uncached))).toThrow(TypeError);
    const failed = region.writePoint === point;
    const kept = table.keepStatement(composed, statement(q.uncached));
    run[Symbol.dispose]();
    expect({ failed, users: kept.users }).toEqual({ failed: true, users: 1 });
    table[Symbol.dispose]();
    expect(() => keep(table, statement(q.uncached))).toThrow(QueryInterningTableDisposedError);
  });
});
