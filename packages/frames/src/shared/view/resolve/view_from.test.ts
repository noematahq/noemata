import { describe, expect, it } from 'vitest';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { ACTIVE_PARTS as activeParts, partEventsJoin } from '../../testing/view_fixtures.ts';
import {
  viewFromJoinedTables,
  viewFromKeepsRootRows,
  viewFromRootTable,
  withAliasedViewFromRoot,
  withViewFromRoot,
} from './view_from.ts';

const joined = partEventsJoin('system.part_log');
const joinedLevel = joined.query;
const union: ViewTaggedQuery = {
  query: { union_all: [{ query: { from: 'system.part_log' } }, activeParts, 'system.tables'] },
};

describe('viewFromRootTable', () => {
  it('reads the root from text and through nested levels', () => {
    expect(viewFromRootTable(joined)).toBe('system.part_log');
    expect(viewFromRootTable({ query: { from: joined, where: 'active_parts > 10' } })).toBe(
      'system.part_log',
    );
  });

  it('returns no table name for a table function root, text level, or union level', () => {
    expect(
      viewFromRootTable({
        query: { from: { table_function: { name: 'numbers', arguments: ['10'] } } },
      }),
    ).toBeUndefined();
    expect(viewFromRootTable({ unbound_query: 'SELECT * FROM system.parts' })).toBeUndefined();
    expect(viewFromRootTable(union)).toBeUndefined();
    expect(viewFromRootTable({ query: { from: union, limit: 1 } })).toBeUndefined();
  });

  it('returns no table name for a root that names a CTE of a level of the chain', () => {
    const recent = { cte: { query: { from: 'system.part_log', where: 'event_date = today()' } } };
    expect({
      sameLevel: viewFromRootTable({ query: { with: { recent }, from: 'recent' } }),
      enclosingLevel: viewFromRootTable({
        query: { with: { recent }, from: { query: { from: 'recent', limit: 1 } } },
      }),
      scalar: viewFromRootTable({ query: { with: { recent: { cse: '1' } }, from: 'recent' } }),
      otherName: viewFromRootTable({ query: { with: { recent }, from: 'system.parts' } }),
    }).toEqual({
      sameLevel: undefined,
      enclosingLevel: undefined,
      scalar: 'recent',
      otherName: 'system.parts',
    });
  });
});

describe('viewFromKeepsRootRows', () => {
  it('holds for joins and filters, and fails once a level projects or is text', () => {
    expect(viewFromKeepsRootRows(joined)).toBe(true);
    expect(viewFromKeepsRootRows({ query: { from: joined, where: 'active_parts > 10' } })).toBe(
      true,
    );
    expect(viewFromKeepsRootRows(activeParts)).toBe(false);
    expect(
      viewFromKeepsRootRows({ query: { from: activeParts, where: 'active_parts > 10' } }),
    ).toBe(false);
    expect(viewFromKeepsRootRows({ query: 'SELECT * FROM system.part_log' })).toBe(false);
    expect(viewFromKeepsRootRows(union)).toBe(false);
  });
});

describe('withViewFromRoot', () => {
  it('replaces the innermost root under the same tags, leaving the joins in place', () => {
    expect(withViewFromRoot({ query: { from: joined, limit: 10 } }, 'otel_logs')).toEqual({
      query: { from: { query: { ...joinedLevel, from: 'otel_logs' } }, limit: 10 },
    });
    expect(withViewFromRoot(joined, activeParts)).toEqual({
      query: { ...joinedLevel, from: activeParts },
    });
  });
});

describe('withAliasedViewFromRoot', () => {
  it('aliases the `from` of the level that held the root, unless the level states an alias', () => {
    const level: ViewTaggedQuery = { unbound_query: { select: ['Body'], from: 'otel_logs' } };
    expect(
      withAliasedViewFromRoot(
        { query: { from: { query: { from: 'logs', where: "logs.Body != ''" } }, limit: 10 } },
        level,
        'otel_logs',
      ),
    ).toEqual({
      query: {
        from: { query: { from: level, as: 'otel_logs', where: "logs.Body != ''" } },
        limit: 10,
      },
    });
    expect(
      withAliasedViewFromRoot(
        { query: { from: 'logs', as: 'l', cross_join: { from: 'other' } } },
        level,
        'otel_logs',
      ),
    ).toEqual({ query: { from: level, as: 'l', cross_join: { from: 'other' } } });
    const text: ViewTaggedQuery = { query: 'SELECT 1' };
    expect(withAliasedViewFromRoot(text, level, 'otel_logs')).toBe(text);
  });
});

describe('viewFromJoinedTables', () => {
  it('lists every table a union level reads, since it has no root', () => {
    expect(viewFromJoinedTables(union)).toEqual([
      'system.part_log',
      'system.parts',
      'system.tables',
    ]);
    expect(viewFromJoinedTables({ query: { from: union, limit: 1 } })).toEqual([
      'system.part_log',
      'system.parts',
      'system.tables',
    ]);
  });

  it('lists every table read outside the root, nested levels and CTEs included, but not a CTE the level defines', () => {
    expect(viewFromJoinedTables(joined)).toEqual(['system.parts']);
    expect(
      viewFromJoinedTables({
        query: {
          with: { settings: { cte: { unbound_query: { from: 'system.merge_tree_settings' } } } },
          from: {
            query: {
              from: 'system.part_log',
              inner_join: { from: 'system.tables', using: 'database' },
            },
          },
          cross_join: { from: { query: { from: 'settings' } } },
        },
      }),
    ).toEqual(['system.tables', 'system.merge_tree_settings']);
  });

  it('lists the name of a CTE that its own definition reads, and the name of a `with` scalar', () => {
    const reads = (from: string): ViewTaggedQuery => ({ query: { from, where: 'active' } });
    expect({
      // The definition of `parts` reads the table `parts`; `tables` reads the CTE `parts`.
      ownName: viewFromJoinedTables({
        query: {
          with: { parts: { cte: reads('parts') }, tables: { cte: reads('parts') } },
          from: 'parts',
          inner_join: { from: 'tables', using: 'table' },
        },
      }),
      // A CTE written later in the clause is in scope too.
      laterCTE: viewFromJoinedTables({
        query: {
          with: { tables: { cte: reads('parts') }, parts: { cte: reads('system.parts') } },
          from: 'tables',
        },
      }),
      // Inside the nested `parts`, the name reads the CTE `parts` of the outer level.
      enclosingCTE: viewFromJoinedTables({
        query: {
          with: { parts: { cte: reads('system.parts') } },
          from: 'system.tables',
          inner_join: {
            from: { query: { with: { parts: { cte: reads('parts') } }, from: 'parts' } },
            using: 'table',
          },
        },
      }),
      nestedInDefinition: viewFromJoinedTables({
        query: {
          with: { parts: { cte: { query: { union_all: ['parts', reads('parts')] } } } },
          from: 'parts',
        },
      }),
      scalar: viewFromJoinedTables({
        query: {
          with: { parts: { cse: '1' } },
          from: 'system.tables',
          inner_join: { from: 'parts', using: 'table' },
        },
      }),
    }).toEqual({
      ownName: ['parts'],
      laterCTE: ['system.parts'],
      enclosingCTE: ['system.parts'],
      nestedInDefinition: ['parts', 'parts'],
      scalar: ['parts'],
    });
  });
});
