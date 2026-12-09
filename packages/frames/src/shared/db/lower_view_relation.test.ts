import { describe, expect, it } from 'vitest';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { levelContext } from '@noemata/sql/query_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryRelationNode } from '@noemata/sql/query_node.ts';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { TableExpressionTextError } from '@noemata/sql/table_expression_text_error.ts';
import { ACTIVE_PARTS, partEventsJoin, viewTableOf } from '../testing/view_fixtures.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import { lowerViewRelation, type ViewRelationAmbient } from './lower_view_relation.ts';
import { ViewLevelParseError } from './view_level_errors.ts';
import { relationSourceOf } from './resources/resource_table_source.ts';

const WINDOW = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) };
const ambient = {
  timezone: 'UTC' as const,
  timerange: WINDOW,
  transform: undefined,
  selectedEnd: undefined,
};

/** The relation of a view table that reads `from`, bound to `reading`. */
function lowerFrom(
  from: ViewTaggedQuery,
  reading: ViewRelationAmbient,
  dialect: QueryDialect,
): QueryRelationNode {
  const relation = lowerViewRelation(
    viewTableOf(
      't',
      { table: 't', relation: from, scalars: new Map() },
      passThroughViewDialect(dialect),
    ),
    reading,
  );
  if (relation === undefined) {
    throw new Error('The table reads no relation.');
  }
  return invocationRoot(relation);
}

describe('lowerViewRelation', () => {
  it('parses a level once per table and binds the context of each reading query', () => {
    const table = viewTableOf('t', {
      table: 't',
      relation: { query: 'SELECT database FROM system.parts WHERE active' },
      scalars: new Map(),
    });
    const first = invocationRoot(lowerViewRelation(table, ambient)!);
    const shifted = invocationRoot(
      lowerViewRelation(table, { ...ambient, transform: { shift: 'previous_period' } })!,
    );
    expect({
      where:
        first?.kind === 'select' &&
        shifted?.kind === 'select' &&
        first.body.where === shifted.body.where,
      transforms: [
        first && levelContext(first)?.transform,
        shifted && levelContext(shifted)?.transform,
      ],
    }).toEqual({ where: true, transforms: [undefined, { shift: 'previous_period' }] });
  });

  it('lowers a join-only query level to the join relation, with the target as an unbound level', () => {
    const relation = lowerFrom(partEventsJoin('system.part_log'), ambient, testDialect);
    expect(levelContext(relation)).toBeUndefined();
    expect(testDialect.render(relation).sql).toMatchInlineSnapshot(
      `"system.part_log LEFT JOIN (SELECT database, table, partition_id, count() AS active_parts FROM system.parts WHERE active GROUP BY database, table, partition_id) AS ap USING (database, table, partition_id)"`,
    );
    const target =
      relation.kind === 'join' && 'left' in relation.body ? relation.body.left.right : undefined;
    expect(
      target !== undefined &&
        target.kind === 'aliased_relation' &&
        levelContext(target.body.relation),
    ).toEqual({ timezone: 'UTC' });
  });

  it('keeps a query level with a transform as a derived table resolving against the shifted window', () => {
    const relation = lowerFrom(
      {
        query: {
          ...partEventsJoin('system.part_log').query,
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      ambient,
      testDialect,
    );
    expect(levelContext(relation)).toEqual({
      timezone: 'UTC',
      timerange: WINDOW,
      transform: { shift: 'previous_period' },
    });
  });

  it("gives a query level the reading query's transform and selected end, which its own transform replaces", () => {
    const reading = {
      ...ambient,
      transform: { shift: 'previous_period' as const },
      selectedEnd: WINDOW.end - 1_000,
    };
    const inherited = lowerFrom({ query: 'SELECT 1' }, reading, testDialect);
    expect(levelContext(inherited)).toEqual({
      timezone: 'UTC',
      timerange: WINDOW,
      transform: { shift: 'previous_period' },
      selectedEnd: WINDOW.end - 1_000,
    });
    const own = lowerFrom(
      {
        query: {
          from: 'system.parts',
          timerange: { transform: { expand: { value: 1, unit: 'hours' } } },
        },
      },
      reading,
      testDialect,
    );
    expect(levelContext(own)?.transform).toEqual({ expand: { value: 1, unit: 'hours' } });
  });

  it('parses a text level with the dialect and stamps its context', () => {
    const relation = lowerFrom(
      { query: 'SELECT database FROM system.parts' },
      ambient,
      testDialect,
    );
    expect(levelContext(relation)).toEqual({ timezone: 'UTC', timerange: WINDOW });
    expect(testDialect.render(relation).sql).toMatchInlineSnapshot(
      `"SELECT database FROM system.parts"`,
    );
  });

  it('refuses a text level the dialect cannot parse', () => {
    expect(() => lowerFrom({ unbound_query: 'SELECT FROM WHERE (' }, ambient, testDialect)).toThrow(
      ViewLevelParseError,
    );
  });

  it('reads a table function call in a level from and refuses other from text', () => {
    const relation = lowerFrom(
      { query: { from: "merge('system', '^part_log$')", where: 'event_type = 2' } },
      ambient,
      testDialect,
    );
    expect(testDialect.render(relation).sql).toBe(
      "SELECT * FROM merge('system', '^part_log$') WHERE event_type = 2",
    );
    expect(() =>
      lowerFrom({ query: { from: 'system.parts AS p', where: 'active' } }, ambient, testDialect),
    ).toThrow(new TableExpressionTextError('system.parts AS p'));
  });

  it('refuses resources over a table function root', () => {
    const table = viewTableOf('queries', {
      table: 'queries',
      relation: { query: { from: "merge('system', '^query_log$')" } },
      scalars: new Map(),
    });
    expect(table.resourceSource(relationSourceOf)).toEqual({
      refused: 'the source is a call to the table function merge',
    });
  });

  it('lowers a union level to a set operation whose arms carry their own tags', () => {
    const relation = lowerFrom(
      {
        query: {
          union_all: [
            { query: { from: 'system.part_log', select: 'event_time' } },
            { unbound_query: { from: 'system.parts', select: 'modification_time' } },
          ],
        },
      },
      ambient,
      testDialect,
    );
    expect(levelContext(relation)).toEqual({ timezone: 'UTC', timerange: WINDOW });
    const armContexts =
      relation.kind === 'set_operation'
        ? [relation.body.left, relation.body.right].map(levelContext)
        : undefined;
    expect(armContexts).toEqual([{ timezone: 'UTC', timerange: WINDOW }, { timezone: 'UTC' }]);
    expect(testDialect.render(relation).sql).toMatchInlineSnapshot(
      `"SELECT event_time FROM system.part_log UNION ALL SELECT modification_time FROM system.parts"`,
    );
  });

  it('gives an unbound level no window', () => {
    expect(levelContext(lowerFrom(ACTIVE_PARTS, ambient, testDialect))).toEqual({
      timezone: 'UTC',
    });
  });
});
