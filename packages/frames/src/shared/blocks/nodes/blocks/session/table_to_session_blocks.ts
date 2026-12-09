import type { Table } from '@noemata/table/table.ts';
import type { BlockSessionInput } from '@noemata/frames-schema/blocks/nodes/blocks/session/session_schema.ts';
import {
  SESSION_CONTENT_TYPES,
  type SessionBlock,
  type SessionContentType,
  type SessionRole,
} from './session_types.ts';

type ColumnField = Exclude<keyof BlockSessionInput, 'from'>;

/** Resolve the source column name for each field (override ?? identity). */
function resolveColumns(input: BlockSessionInput): Record<ColumnField, string> {
  const fields: ColumnField[] = [
    'SessionId',
    'MessageUuid',
    'RequestId',
    'ParentMessageUuid',
    'Timestamp',
    'Index',
    'SessionRole',
    'Type',
    'Content',
    'StopReason',
    'Duration',
    'ReplyInputTokens',
    'ReplyOutputTokens',
    'ReplyCacheTokens',
  ];
  return Object.fromEntries(fields.map((field) => [field, input[field] ?? field])) as Record<
    ColumnField,
    string
  >;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toStr(value: unknown): string {
  return value == null ? '' : String(value);
}

function toOptStr(value: unknown): string | undefined {
  if (value == null || value === '') {
    return undefined;
  }
  return String(value);
}

function toNum(value: unknown): number | undefined {
  if (value == null || value === '') {
    return undefined;
  }
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Read the `Timestamp` cell. A Table timestamp column surfaces as a JS `Date`
 * (IPC boundary) or an epoch-millisecond number (in-memory transforms such as
 * `@expr/unnest`); both are accepted. We do NOT guess seconds-vs-millis, parse
 * arbitrary strings, or fall back to a sentinel — anything other than a real
 * timestamp means the mapped `Timestamp` column isn't a timestamp, which is a
 * view/DB bug to surface rather than mask.
 */
function asDate(value: unknown): Date {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'bigint') {
    return new Date(Number(value));
  }
  throw new TypeError(
    `@block/session: the Timestamp column must be a timestamp (Date or epoch ms) — received ${
      value === null ? 'null' : typeof value
    }. Map it to a timestamp-typed column.`,
  );
}

function toRole(value: unknown): SessionRole {
  return value === 'assistant' ? 'assistant' : 'user';
}

/** Use the `Type` column when valid; otherwise fall back to `content.type`. */
function toType(value: unknown, content: unknown): SessionContentType {
  if (typeof value === 'string' && (SESSION_CONTENT_TYPES as string[]).includes(value)) {
    return value as SessionContentType;
  }
  if (isRecord(content) && typeof content.type === 'string') {
    const ct = content.type;
    if ((SESSION_CONTENT_TYPES as string[]).includes(ct)) {
      return ct as SessionContentType;
    }
  }
  return 'text';
}

/**
 * Map a flattened-content-block table into `SessionBlock[]`. Column names come
 * from {@link BlockSessionInput} (override or identity). `index` falls back to
 * row order when no `Index` column is present.
 */
export function tableToSessionBlocks(table: Table, input: BlockSessionInput): SessionBlock[] {
  const columns = resolveColumns(input);
  return table.toRecords().map((row, i): SessionBlock => {
    const content = row[columns.Content];
    return {
      sessionId: toStr(row[columns.SessionId]),
      messageUuid: toStr(row[columns.MessageUuid]),
      requestId: toOptStr(row[columns.RequestId]),
      parentMessageUuid: toOptStr(row[columns.ParentMessageUuid]) ?? null,
      timestamp: asDate(row[columns.Timestamp]),
      index: toNum(row[columns.Index]) ?? i,
      role: toRole(row[columns.SessionRole]),
      type: toType(row[columns.Type], content),
      content,
      stopReason: toOptStr(row[columns.StopReason]),
      duration: toNum(row[columns.Duration]),
      replyInputTokens: toNum(row[columns.ReplyInputTokens]),
      replyOutputTokens: toNum(row[columns.ReplyOutputTokens]),
      replyCacheTokens: toNum(row[columns.ReplyCacheTokens]),
    };
  });
}
