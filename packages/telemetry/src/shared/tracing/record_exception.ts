import type { Attributes } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

/**
 * Errors already emitted to the Logs API. A single thrown error
 * propagates through every enclosing `withActiveSpan`; without this
 * guard each level would re-emit an identical exception log.
 */
const recordedErrors = new WeakSet<object>();

/**
 * Record an exception via the OTel Logs API instead of the deprecated
 * `span.recordException()`. The log record is automatically correlated
 * with the active span via ambient context. Each error instance is
 * emitted at most once, no matter how many spans it unwinds through.
 *
 * `attributes` are merged over the derived `exception.*` defaults, so a
 * caller wrapping a cause (e.g. the frame engine's `RuntimeError`) can
 * substitute the root cause's type/stacktrace while keeping the
 * wrapper's message.
 */
export function recordException(error: Error, scope: string, attributes?: Attributes): void {
  if (typeof error === 'object' && error !== null) {
    if (recordedErrors.has(error)) {
      return;
    }
    recordedErrors.add(error);
  }
  const logger = logs.getLogger(scope);
  logger.emit({
    severityNumber: SeverityNumber.ERROR,
    severityText: 'ERROR',
    body: error.message,
    attributes: {
      'exception.message': error.message,
      'exception.type': error.name,
      'exception.stacktrace': error.stack ?? '',
      ...attributes,
    },
  });
}
