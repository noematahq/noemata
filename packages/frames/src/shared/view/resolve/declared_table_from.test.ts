import { describe, expect, it } from 'vitest';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { TEST_PENDING_TABLES } from '../../testing/test_view_dialect.ts';
import type { DeclaredTable, DeclaredTables } from '../model/declared_table.ts';
import type { PendingTable } from '../model/pending_table.ts';
import { withDeclaredTables as withDeclaredTablesIn } from './declared_table_from.ts';

const SPANS_COLUMNS = new Map([
  ['TraceId', 'String'],
  ['Name', 'String'],
]);

const TABLES: DeclaredTables = new Map<string, DeclaredTable>([
  [
    'logs',
    { name: 'logs', table: 'obs.logs', columns: new Map([['Body', 'String']]), pending: null },
  ],
  ['spans', { name: 'spans', table: 'spans', columns: SPANS_COLUMNS, pending: null }],
]);

/** `withDeclaredTables` in the test dialect's reads of a pending table. */
function withDeclaredTables(tagged: ViewTaggedQuery, tables: DeclaredTables): ViewTaggedQuery {
  return withDeclaredTablesIn(tagged, tables, TEST_PENDING_TABLES);
}

/** {@link TABLES} with `pending` as what the next publication adds for `spans`. */
function pendingSpans(pending: PendingTable): DeclaredTables {
  return new Map([
    ...TABLES,
    ['spans', { name: 'spans', table: 'spans', columns: SPANS_COLUMNS, pending }],
  ]);
}

const LOGS = { unbound_query: { select: [{ identifier: 'Body' }], from: 'obs.logs' } };
const SPANS = {
  unbound_query: { select: [{ identifier: 'TraceId' }, { identifier: 'Name' }], from: 'spans' },
};

describe('withDeclaredTables', () => {
  it('reads the declared columns of a table in the root, a nested level, and a union arm', () => {
    const tagged: ViewTaggedQuery = {
      query: {
        select: ['Body'],
        from: {
          unbound_query: {
            union_all: ['logs', { query: { from: 'spans' } }, 'other'],
          },
        },
        timerange: { transform: { shift: 'previous_period' } },
      },
    };
    expect(
      withDeclaredTables({ query: { from: 'logs', where: "logs.Body != ''" } }, TABLES),
    ).toEqual({
      query: { from: LOGS, as: 'logs', where: "logs.Body != ''" },
    });
    expect(withDeclaredTables(tagged, TABLES)).toEqual({
      query: {
        select: ['Body'],
        from: {
          unbound_query: {
            union_all: [LOGS, { query: { from: SPANS, as: 'spans' } }, 'other'],
          },
        },
        timerange: { transform: { shift: 'previous_period' } },
      },
    });
  });

  it('names a replaced table after the table, unless the level states an alias', () => {
    expect(
      withDeclaredTables(
        { query: { from: 'logs', left_join: { from: 'spans', on: 'logs.Body = spans.Name' } } },
        TABLES,
      ),
    ).toEqual({
      query: {
        from: LOGS,
        as: 'logs',
        left_join: { from: SPANS, as: 'spans', on: 'logs.Body = spans.Name' },
      },
    });
    expect(
      withDeclaredTables(
        {
          query: {
            from: 'logs',
            as: 'l',
            inner_join: [
              { from: 'spans', as: 's', on: 'l.Body = s.Name' },
              { from: 'other', as: 'o', on: 'o.Id = s.TraceId' },
            ],
          },
        },
        TABLES,
      ),
    ).toEqual({
      query: {
        from: LOGS,
        as: 'l',
        inner_join: [
          { from: SPANS, as: 's', on: 'l.Body = s.Name' },
          { from: 'other', as: 'o', on: 'o.Id = s.TraceId' },
        ],
      },
    });
  });

  it('keeps a name that a `with` clause of the level or of an enclosing level defines', () => {
    const tagged: ViewTaggedQuery = {
      query: {
        with: { logs: { cte: { query: { from: 'spans' } } } },
        from: { query: { from: 'logs' } },
        inner_join: { from: 'logs', as: 'again', using: ['TraceId'] },
      },
    };
    expect(withDeclaredTables(tagged, TABLES)).toEqual({
      query: {
        with: { logs: { cte: { query: { from: SPANS, as: 'spans' } } } },
        from: { query: { from: 'logs' } },
        inner_join: { from: 'logs', as: 'again', using: ['TraceId'] },
      },
    });
  });

  it('reads the declared table where the definition of a CTE names the CTE itself', () => {
    const tagged: ViewTaggedQuery = {
      query: {
        with: { logs: { cte: { query: { from: 'logs', where: "Body != ''" } } } },
        from: 'logs',
      },
    };
    expect(withDeclaredTables(tagged, TABLES)).toEqual({
      query: {
        with: { logs: { cte: { query: { from: LOGS, as: 'logs', where: "Body != ''" } } } },
        from: 'logs',
      },
    });
  });

  it('keeps the names of the other CTEs of the `with` clause in a CTE definition, written before or after it', () => {
    const tagged: ViewTaggedQuery = {
      query: {
        with: {
          logs: { cte: { query: { from: 'spans', where: "Name != ''" } } },
          spans: {
            cte: { query: { from: 'logs', inner_join: { from: 'spans', using: ['TraceId'] } } },
          },
        },
        union_all: ['logs', 'spans'],
      },
    };
    expect(withDeclaredTables(tagged, TABLES)).toEqual({
      query: {
        with: {
          logs: { cte: { query: { from: 'spans', where: "Name != ''" } } },
          spans: {
            cte: {
              query: {
                from: 'logs',
                inner_join: { from: SPANS, as: 'spans', using: ['TraceId'] },
              },
            },
          },
        },
        union_all: ['logs', 'spans'],
      },
    });
  });

  it('resolves the name of a CTE in its definition as the enclosing levels do', () => {
    const tagged: ViewTaggedQuery = {
      query: {
        with: { logs: { cte: { query: { from: 'spans', where: "Name != ''" } } } },
        from: {
          query: {
            with: {
              logs: { cte: { query: { from: 'logs', where: "Body != ''" } } },
              spans: {
                cte: { query: { from: { query: { union_all: ['spans', 'logs'] } }, limit: 10 } },
              },
            },
            from: 'logs',
            inner_join: { from: 'spans', using: ['TraceId'] },
          },
        },
      },
    };
    expect(withDeclaredTables(tagged, TABLES)).toEqual({
      query: {
        with: { logs: { cte: { query: { from: SPANS, as: 'spans', where: "Name != ''" } } } },
        from: {
          query: {
            with: {
              logs: { cte: { query: { from: 'logs', where: "Body != ''" } } },
              spans: {
                cte: { query: { from: { query: { union_all: [SPANS, 'logs'] } }, limit: 10 } },
              },
            },
            from: 'logs',
            inner_join: { from: 'spans', using: ['TraceId'] },
          },
        },
      },
    });
  });

  it('returns the query itself when no level names a declared table, and keeps a level of SQL text', () => {
    const physical: ViewTaggedQuery = { query: { from: 'other', where: 'x > 1' } };
    const text: ViewTaggedQuery = { query: 'SELECT Body FROM logs' };
    expect({
      physical: withDeclaredTables(physical, TABLES) === physical,
      text: withDeclaredTables(text, TABLES) === text,
      none: withDeclaredTables({ query: { from: 'logs' } }, new Map()),
    }).toEqual({ physical: true, text: true, none: { query: { from: 'logs' } } });
  });

  it('reads a table that the next publication creates as the empty table with the declared columns', () => {
    expect(
      withDeclaredTables(
        { query: { from: 'logs', inner_join: { from: 'spans', using: ['Name'] } } },
        pendingSpans({ created: {} }),
      ),
    ).toEqual({
      query: {
        from: LOGS,
        as: 'logs',
        inner_join: {
          from: {
            unbound_query: {
              select: [{ identifier: 'TraceId' }, { identifier: 'Name' }],
              from: {
                table_function: {
                  name: 'empty_table',
                  arguments: ["'TraceId String'", "'Name String'"],
                },
              },
            },
          },
          as: 'spans',
          using: ['Name'],
        },
      },
    });
  });

  it('selects a column that the next publication adds as the value its rows have afterwards', () => {
    expect(
      withDeclaredTables(
        { query: { from: 'spans' } },
        pendingSpans({
          added: {
            columns: new Map([['Name', { type: 'String', default: "concat('span-', TraceId)" }]]),
          },
        }),
      ),
    ).toEqual({
      query: {
        from: {
          unbound_query: {
            select: [
              { identifier: 'TraceId' },
              { as: { Name: "added_column('String', concat('span-', TraceId))" } },
            ],
            from: 'spans',
          },
        },
        as: 'spans',
      },
    });
  });
});
