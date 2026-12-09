import { assert, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { tableSource } from '@noemata/sql/compile/table_source.ts';
import { clickhouseDialect } from './dialect.ts';

/** The source analysis of the relation `sql` through the ClickHouse dialect. */
function source(sql: string) {
  return tableSource(clickhouseDialect.parseOrThrow(q.uncached, sql), clickhouseDialect.context);
}

describe('tableSource through the ClickHouse dialect', () => {
  it('refuses a table function as the source of a resource', () => {
    expect(source("SELECT * FROM merge('system', '^query_log$')")).toEqual({
      refused: 'the source is a call to the table function merge',
    });
    expect(source('SELECT a FROM clusterAllReplicas(c, system.query_log) AS q')).toEqual({
      refused: 'the source is a call to the table function clusterAllReplicas',
    });
  });

  it('checks each projection in a nested source', () => {
    expect(source('SELECT Value FROM (SELECT Time FROM samples)')).toEqual({
      refused: 'the source projects Value 0 times; exactly one unchanged column is required',
    });
  });

  it.each(['`db.samples`', 'db.`sam.ples`'])(
    'refuses a table name that changes the qualification of %s',
    (table) => {
      expect(source(`SELECT Value FROM ${table}`)).toEqual({
        refused: 'the source table name cannot be represented without changing its qualification',
      });
    },
  );

  it('resolves a quoted database and table without changing their qualification', () => {
    const resolved = source('SELECT Value FROM `db`.`samples`');
    assert(!('refused' in resolved));
    expect({ table: resolved.table, column: resolved.column('Value') }).toEqual({
      table: 'db.samples',
      column: undefined,
    });
  });
});
