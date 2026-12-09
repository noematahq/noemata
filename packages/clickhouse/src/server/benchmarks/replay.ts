import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { DBSendOptions, DBDriver } from '@noemata/frames/shared/db/db_driver.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import type { TableSource } from '@noemata/table/table_source.ts';
import { isQueryExpressionNode } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { bindStatement } from '../../shared/db/format.ts';

export function json(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    typeof item === 'bigint' ? `${item}n` : item,
  );
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(json(value)).digest('hex');
}
/** Compares stored expression behavior across query-node representations. */
export function outcomeFingerprint(value: unknown): string {
  const normalized = JSON.stringify(value, (key, item: unknown) => {
    if ((key === 'expression' || key === 'predicate') && isQueryExpressionNode(item)) {
      return clickhouseDialect.render(item);
    }
    return typeof item === 'bigint' ? `${item}n` : item;
  });
  return createHash('sha256').update(normalized).digest('hex');
}
export type Response = { arrow: Uint8Array; source: TableSource | undefined } | { json: unknown[] };
/** Exact SQL, settings and inline-table contents must agree before a recorded response is used. */
export function requestKey(statement: QueryFragmentObject, options: DBSendOptions): string {
  return json([
    options.format,
    bindStatement(statement).readable,
    options.settings,
    options.data === undefined
      ? null
      : [...options.data].map(([name, table]) => [
          name,
          table.toArrow().schema.fields,
          table.toRecords(),
        ]),
  ]);
}
export class ResponseReplay {
  readonly requests: string[] = [];
  readonly responses: Map<string, Response>;
  readonly record: boolean;
  constructor(responses: Map<string, Response>, record: boolean) {
    this.responses = responses;
    this.record = record;
  }

  wrap(driver: DBDriver): DBDriver {
    const original = driver.send.bind(driver);
    const { responses, requests, record } = this;
    function send<TRow>(
      statement: QueryFragmentObject,
      options: DBSendOptions & { format: 'json' },
    ): Promise<TRow[]>;
    function send(
      statement: QueryFragmentObject,
      options: DBSendOptions & { format: 'arrow' },
    ): Promise<Table>;
    async function send(
      statement: QueryFragmentObject,
      options: DBSendOptions,
    ): Promise<unknown[] | Table> {
      const key = requestKey(statement, options);
      requests.push(fingerprint(key));
      if (record) {
        const result =
          options.format === 'arrow'
            ? await original(statement, { ...options, format: 'arrow' })
            : await original(statement, { ...options, format: 'json' });
        responses.set(
          key,
          result instanceof Table
            ? {
                arrow: result.encodedArrow() ?? encodeArrowIPC(result.toArrow()),
                source: result.source,
              }
            : { json: result },
        );
        return result;
      }
      const saved = responses.get(key);
      assert(saved, `Unrecorded request: ${key.slice(0, 3000)}`);
      return 'arrow' in saved
        ? Table.fromArrowIPC(Uint8Array.from(saved.arrow)).withSource(saved.source)
        : structuredClone(saved.json);
    }
    return { ...driver, send };
  }
}
/** Captures rendered values and structure, excluding callbacks and runtime/debug identities. */
export function pageValues(value: unknown, ancestors = new Set<object>()): unknown {
  if (value instanceof Table) {
    return { columns: value.names, rows: value.toRecords() };
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ? undefined : value;
  }
  if (ancestors.has(value)) {
    return undefined;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => pageValues(item, ancestors));
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) => !['debug', 'context', 'node', 'parent', 'source', 'actions'].includes(key),
        )
        .map(([key, item]) => [
          key,
          key === 'predicate' && isQueryExpressionNode(item)
            ? clickhouseDialect.render(item)
            : pageValues(item, ancestors),
        ]),
    );
  } finally {
    ancestors.delete(value);
  }
}
