import assert from 'node:assert/strict';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
  type InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { LedgerDefinition } from '../../shared/db/resources/resource_ledger.ts';

interface RecordedRollup extends Omit<InstalledRollup, 'dimensions' | 'definition'> {
  dimensions: { name: string; sql: string }[];
  definition: LedgerDefinition;
}

/** Catalog expressions use the ledger's SQL representation across query-node revisions. */
export type RecordedCatalog = Map<string, RecordedRollup[]>;

export function recordCatalog(installed: Map<string, InstalledResources>): RecordedCatalog {
  const sql = (node: QueryExpressionNode) => {
    const rendered = clickhouseDialect.render(node);
    assert.equal(Object.keys(rendered.parameters ?? {}).length, 0);
    return rendered.sql;
  };
  return new Map(
    [...installed].map(([table, resources]) => {
      assert.equal(
        resources.columns.size +
          resources.indexes.length +
          resources.projections.length +
          resources.unnarrowable.size,
        0,
      );
      return [
        table,
        resources.rollups.map(({ dimensions, definition, ...rollup }) => ({
          ...rollup,
          dimensions: dimensions.map(({ name, expression }) => ({ name, sql: sql(expression) })),
          definition: {
            timestamp: sql(definition.timestamp),
            dimensions: definition.dimensions.map(({ name, definition }) => ({
              name,
              sql: sql(definition),
            })),
            where: definition.where.map(sql),
            states: definition.states.map(({ name, definition, merge }) => ({
              name,
              sql: sql(definition),
              merge,
            })),
          },
        })),
      ];
    }),
  );
}

export function replayCatalog(recorded: RecordedCatalog): Map<string, InstalledResources> {
  const parse = (sql: string) => clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);
  return new Map(
    [...recorded].map(([table, rollups]) => [
      table,
      {
        ...NO_INSTALLED_RESOURCES,
        rollups: rollups.map(({ dimensions, definition, ...rollup }) => ({
          ...rollup,
          dimensions: dimensions.map(({ name, sql }) => ({ name, expression: parse(sql) })),
          definition: {
            timestamp: parse(definition.timestamp),
            dimensions: definition.dimensions.map(({ name, sql }) => ({
              name,
              definition: parse(sql),
            })),
            where: definition.where.map(parse),
            states: definition.states.map(({ name, sql, merge }) => ({
              name,
              definition: parse(sql),
              merge,
            })),
          },
        })),
      },
    ]),
  );
}
