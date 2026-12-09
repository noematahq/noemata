import { createRequire } from 'node:module';
import { context, isSpanContextValid, trace } from '@opentelemetry/api';
import pino, { type Logger as PinoLogger } from 'pino';
import { REDACTED, SECRET_FIELD_NAMES } from '@noemata/std/secret_fields.ts';
import type { LogFormat } from '../../shared/config/telemetry_config.ts';
import type { Logger, LoggerConfig, LoggerProvider } from '../../shared/logging/logger.ts';
import { wrapPinoLogger } from './pino_utils.ts';

/**
 * Resolve `pino-pretty` to an absolute path so pino's worker thread can load
 * it directly. The bare specifier form (`target: 'pino-pretty'`) fails when
 * this module is bundled: pino's worker resolves the package by name from
 * the bundle's location, where `pino-pretty` isn't installed.
 *
 * Resolved on demand rather than at import, so a `json` deployment neither
 * pays the resolution nor requires the package to be installed.
 */
function prettyTransport(): pino.TransportSingleOptions {
  return {
    target: createRequire(import.meta.url).resolve('pino-pretty'),
    options: {
      ignore: 'hostname,noemata\\.logger\\.name',
      messageFormat: '[{noemata\\.logger\\.name}] {msg}',
    },
    worker: { execArgv: [] },
  };
}

/**
 * `pretty` when this process writes to a terminal, `json` otherwise.
 *
 * A server whose stdout is a pipe is writing to something that reads records
 * rather than to a person: a log driver, a file, or the CLI that spawned it.
 * The CLI re-emits the server's output to a real terminal, so it sets `format`
 * explicitly rather than relying on this default.
 */
function defaultLogFormat(): LogFormat {
  return process.stdout.isTTY ? 'pretty' : 'json';
}

/**
 * Return the active span's trace ID, span ID, and trace flags for each log record.
 */
export function traceContextMixin(): Record<string, string> {
  const span = trace.getSpan(context.active());
  if (!span) {
    return {};
  }
  const spanContext = span.spanContext();
  if (!isSpanContextValid(spanContext)) {
    return {};
  }
  return {
    trace_id: spanContext.traceId,
    span_id: spanContext.spanId,
    // W3C trace flags use two lowercase hexadecimal digits.
    trace_flags: spanContext.traceFlags.toString(16).padStart(2, '0'),
  };
}

export interface ServerLoggerConfig extends LoggerConfig {
  /** Defaults to {@link defaultLogFormat}. */
  format?: LogFormat;
}

export interface ServerLogger extends Logger {
  /**
   * The pino instance wrapped by this logger. Use a child logger when Fastify
   * needs its own `loggerInstance` to share the configured transport.
   */
  pinoLogger: PinoLogger;
}

export class ServerLoggerProvider implements LoggerProvider {
  private readonly pinoLogger: PinoLogger;

  constructor(config?: ServerLoggerConfig) {
    const format = config?.format ?? defaultLogFormat();
    const options: pino.LoggerOptions = {
      level: config?.level ?? 'info',
      mixin: traceContextMixin,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["proxy-authorization"]',
          'req.headers["x-api-key"]',
          'res.headers["set-cookie"]',
          ...SECRET_FIELD_NAMES.map((field) => `*.${field}`),
        ],
        censor: REDACTED,
      },
      transport: format === 'pretty' ? prettyTransport() : undefined,
    };
    this.pinoLogger = pino(options);
  }

  get(): ServerLogger {
    const logger = wrapPinoLogger(this.pinoLogger);
    Object.assign(logger, { pinoLogger: this.pinoLogger });

    return logger as ServerLogger;
  }
}
