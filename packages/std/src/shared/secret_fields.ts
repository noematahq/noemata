/**
 * Field names that hold a secret wherever they appear, and so must never reach
 * a log.
 *
 * Matched on the leaf name rather than a path so a credential added to a new
 * config block or log record is covered without revisiting this list — the
 * failure mode to avoid is a silent leak, not an over-eager mask. Names too
 * generic to match on their own (`key`) belong to a caller's own path list.
 *
 * Shared by the server logger's pino `redact` patterns and by `redactConfig`,
 * which masks the merged config before it is formatted into a log message,
 * where pino's redaction cannot reach it.
 */
export const SECRET_FIELD_NAMES = [
  'password',
  'server_key',
  'credential_key',
  'apiKey',
  'api_key',
  'bearer_token',
  'secret',
  'token',
] as const;

/**
 * Placeholder substituted for a secret, so the log still shows the field was
 * set. Shared with the field names above so one secret does not print two
 * different placeholders depending on which path masked it.
 */
export const REDACTED = '[redacted]';
