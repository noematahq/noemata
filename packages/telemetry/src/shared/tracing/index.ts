export { withActiveSpan } from './with_active_span.ts';

export { recordException } from './record_exception.ts';

export {
  withNodeTelemetryContext,
  activeNodeTelemetryContext,
  inNodeTelemetryContext,
  NodeContextSpanProcessor,
  type NodeTelemetryContext,
  type SemanticStatementCapture,
} from './node_context.ts';

export { withRunTelemetryContext } from './run_context.ts';

export { withComponentContext, activeComponent, withWorkflowContext } from './component_context.ts';

export { dbLogComment, relayedAttribution, type DBStatementAttribution } from './db_log_comment.ts';

export { STATEMENT_IDENTITY_FIELDS, type StatementIdentity } from './statement_identity.ts';

export { dbStatementTags, type DBStatementTags } from './db_statement_tags.ts';

export { errorTypeOf } from './error_type.ts';

export { suppressOutgoingRequestSpans } from './suppressed_origins.ts';

export { startSpan } from './start_span.ts';

export { addSpanAttributes, activeSpanIds } from './active_span.ts';

export {
  formatStatement,
  formatParameters,
  captureStatement,
  captureJSON,
  capturesStatements,
  setStatementPolicy,
  CAPTURED_SQL_MAX_LENGTH,
  PARAMETERS_MAX_LENGTH,
  extractDbOperation,
  truncate,
} from './statement_capture.ts';
