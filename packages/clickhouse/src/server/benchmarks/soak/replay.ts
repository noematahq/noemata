import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { DBDriver, DBSendOptions } from '@noemata/frames/shared/db/db_driver.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { isQueryExpressionNode } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import { fingerprint, requestKey, type Response } from '../replay.ts';

export interface Packet {
  responses: Map<string, Response>;
  requests: string[];
  outcome: string;
}
export function digestOutcome(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (key, item: unknown) => {
        if (item instanceof Uint8Array) {
          return {
            bytes: item.byteLength,
            sha256: createHash('sha256').update(item).digest('hex'),
          };
        }
        if ((key === 'expression' || key === 'predicate') && isQueryExpressionNode(item)) {
          return clickhouseDialect.render(item);
        }
        return typeof item === 'bigint' ? `${item}n` : item;
      }),
    )
    .digest('hex');
}

/** Only the active occurrences retain replay payloads; SQL keys are hashed before recording. */
export function occurrenceDriver(
  base: DBDriver,
  record: boolean,
  empty = false,
  allowedKinds: readonly DBQueryKind[] = ['workflow'],
) {
  const active = new AsyncLocalStorage<{ packet: Packet; requests: string[] }>();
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
  ): Promise<Table | unknown[]> {
    const current = active.getStore();
    assert(current, 'Query outside an occurrence');
    assert(
      allowedKinds.includes(options.work.kind),
      `Unexpected query work kind: ${options.work.kind}`,
    );
    const key = fingerprint(requestKey(statement, options));
    current.requests.push(key);
    if (record && !current.packet.responses.has(key)) {
      const result =
        options.format === 'arrow'
          ? await base.send(statement, { ...options, format: 'arrow' })
          : await base.send(statement, { ...options, format: 'json' });
      current.packet.responses.set(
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
    const response = current.packet.responses.get(key);
    assert(response, `Unrecorded request: ${key} ${statement.sql.slice(0, 500)}`);
    if (empty) {
      const replacement: Response =
        'arrow' in response
          ? {
              arrow: encodeArrowIPC(
                Table.fromArrowIPC(Uint8Array.from(response.arrow)).slice(0, 0).toArrow(),
              ),
              source: response.source,
            }
          : { json: [] };
      current.packet.responses.set(key, replacement);
      return 'arrow' in replacement
        ? Table.fromArrowIPC(replacement.arrow).withSource(replacement.source)
        : [];
    }
    return 'arrow' in response
      ? Table.fromArrowIPC(Uint8Array.from(response.arrow)).withSource(response.source)
      : structuredClone(response.json);
  }
  return { driver: { ...base, send }, active };
}
