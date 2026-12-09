import { format } from 'node:util';
import type { Logger as PinoLogger } from 'pino';
import { wrapError } from '@noemata/std/error.ts';
import type { Logger, LogLevel, LogMethod, LogRecord } from '../../shared/logging/logger.ts';

const LOG_LEVEL_PRIORITY: Record<LogLevel | 'silent', number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 70,
};

Error.stackTraceLimit = 50;

function isLogLevelEnabled(requestedLevel: LogLevel, enabledLevel: LogLevel | 'silent') {
  return LOG_LEVEL_PRIORITY[requestedLevel] >= LOG_LEVEL_PRIORITY[enabledLevel];
}

function isCallbackSignature(
  value: unknown[],
): value is [LogRecord, () => string] | [() => string] {
  return (
    (value.length === 1 || value.length === 2) && typeof value[value.length - 1] === 'function'
  );
}

function isErrorSignature(value: unknown[]): value is [LogRecord, Error] | [Error] {
  return (value.length === 1 || value.length === 2) && value[value.length - 1] instanceof Error;
}

function createLogMethod(
  pinoLogger: PinoLogger,
  level: LogLevel,
  enabledLevel: LogLevel | 'silent',
) {
  const method = ((...args: unknown[]) => {
    if (!isLogLevelEnabled(level, enabledLevel)) return;
    if (args.length === 0) return;

    if (isCallbackSignature(args)) {
      if (args.length === 1) {
        pinoLogger[level](args[0]());
        return;
      }
      const [record, callback] = args;
      pinoLogger[level](record, callback());
      return;
    }

    if (args[0] instanceof Error) {
      const error = args[0];
      if (args.length === 1) {
        pinoLogger[level]({ err: wrapError(error) });
        return;
      }
      if (typeof args[1] === 'string') {
        pinoLogger[level]({ err: wrapError(error) }, format(args[1], ...args.slice(2)));
        return;
      }
    }

    if (isErrorSignature(args)) {
      const [record, error] = args as [LogRecord, Error];
      pinoLogger[level]({ ...record, err: wrapError(error) } as Record<string, unknown>);
      return;
    }

    const [first, ...rest] = args;
    if (typeof first === 'string') {
      pinoLogger[level](format(first, ...rest));
      return;
    }

    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const record = first as LogRecord;
      if (typeof rest[0] === 'string') {
        pinoLogger[level](record, format(rest[0], ...rest.slice(1)));
        return;
      }
      pinoLogger[level](record);
      return;
    }

    pinoLogger[level](format(...(args as [unknown, ...unknown[]])));
  }) as LogMethod;
  return method;
}

export function wrapPinoLogger(pinoLogger: PinoLogger): Logger {
  const enabledLevel = pinoLogger.level as LogLevel | 'silent';

  return {
    trace: createLogMethod(pinoLogger, 'trace', enabledLevel),
    debug: createLogMethod(pinoLogger, 'debug', enabledLevel),
    info: createLogMethod(pinoLogger, 'info', enabledLevel),
    warn: createLogMethod(pinoLogger, 'warn', enabledLevel),
    error: createLogMethod(pinoLogger, 'error', enabledLevel),
    fatal: createLogMethod(pinoLogger, 'fatal', enabledLevel),
    child(record) {
      if (typeof record === 'string') {
        record = {
          ['noemata.logger.name']: record,
        };
      }
      return wrapPinoLogger(pinoLogger.child(record ?? {}));
    },
    isLogLevelEnabled(level: LogLevel) {
      return isLogLevelEnabled(level, enabledLevel);
    },
  };
}
