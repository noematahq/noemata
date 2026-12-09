import {
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_PAGE_ID,
  ATTR_NOEMATA_QUERY_FRAME_DOCUMENT_ID,
  ATTR_NOEMATA_QUERY_FRAME_ID,
  ATTR_NOEMATA_QUERY_ROUTE,
  ATTR_NOEMATA_ROUTE,
} from '../semconv.ts';

/**
 * The frame, page, and query frame recorded for a statement. The fields follow
 * the identity model in `packages/dev-docs/content/frames/param-resolution.md`
 * (Identity). A field is absent when its value is empty or unknown.
 */
export interface StatementIdentity {
  /** Route of the rendered frame. */
  routeId?: string;
  /** Frame id of the rendered frame. */
  frameId?: string;
  /** Document id of the page or Markdown file the render shows. */
  pageId?: string;
  /** Route of the query frame, the frame whose view compiled the statement. */
  queryRouteId?: string;
  /** Frame id of the query frame. */
  queryFrameId?: string;
  /** Frame document id of the query frame's view source. */
  queryFrameDocumentId?: string;
}

/** The span attribute and `log_comment` key of each {@link StatementIdentity} field. */
export const STATEMENT_IDENTITY_FIELDS = [
  { field: 'routeId', attribute: ATTR_NOEMATA_ROUTE, logKey: 'route' },
  { field: 'frameId', attribute: ATTR_NOEMATA_FRAME_ID, logKey: 'frame_id' },
  { field: 'pageId', attribute: ATTR_NOEMATA_PAGE_ID, logKey: 'page_id' },
  { field: 'queryRouteId', attribute: ATTR_NOEMATA_QUERY_ROUTE, logKey: 'query_route' },
  { field: 'queryFrameId', attribute: ATTR_NOEMATA_QUERY_FRAME_ID, logKey: 'query_frame_id' },
  {
    field: 'queryFrameDocumentId',
    attribute: ATTR_NOEMATA_QUERY_FRAME_DOCUMENT_ID,
    logKey: 'query_frame_document_id',
  },
] as const satisfies readonly {
  field: keyof StatementIdentity;
  attribute: string;
  logKey: string;
}[];

/** The `log_comment` key of a {@link StatementIdentity} field. */
export type StatementIdentityLogKey = (typeof STATEMENT_IDENTITY_FIELDS)[number]['logKey'];

/** The fields of `identity` with a nonempty value, as `log_comment` entries. */
export function identityLogEntries(
  identity: StatementIdentity,
): Partial<Record<StatementIdentityLogKey, string>> {
  const entries: Partial<Record<StatementIdentityLogKey, string>> = {};
  for (const { field, logKey } of STATEMENT_IDENTITY_FIELDS) {
    const value = identity[field];
    if (value !== undefined && value !== '') {
      entries[logKey] = value;
    }
  }
  return entries;
}
