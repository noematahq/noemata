import { QUERY_KIND_HEADER, type DBWork } from '@noemata/std/db_work.ts';
import { ATTR_NOEMATA_DB_QUERY_ID } from '../semconv.ts';
import { addSpanAttributes } from './active_span.ts';
import { dbLogComment } from './db_log_comment.ts';
import { injectTraceContext } from './inject_trace_context.ts';

/** What every ClickHouse statement Noemata issues carries, whichever transport sends it. */
export interface DBStatementTags {
  /** A client-chosen id, so the span and the server's `system.query_log` row name the same execution. */
  queryId: string;
  /** The `log_comment` setting value; see {@link dbLogComment}. */
  logComment: string;
  /** The W3C trace context and the query-kind header. */
  headers: Record<string, string>;
}

/**
 * The per-statement tags: they vary per call (the id, the ambient component
 * and trace), so they are produced where the statement is sent rather than
 * stored on the statement a query cache keys on.
 *
 * The id also lands on the active span here, at dispatch, rather than being
 * lifted off the response: a cancelled or failed statement returns no
 * response, and those are exactly the executions whose ClickHouse CPU and
 * bytes a reader needs to attribute back to a frame.
 */
export function dbStatementTags(work: DBWork): DBStatementTags {
  const queryId = crypto.randomUUID();
  addSpanAttributes({ [ATTR_NOEMATA_DB_QUERY_ID]: queryId });
  return {
    queryId,
    logComment: dbLogComment(work),
    headers: { ...injectTraceContext(), [QUERY_KIND_HEADER]: work.kind },
  };
}
