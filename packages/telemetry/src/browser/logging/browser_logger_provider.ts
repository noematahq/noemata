import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import type { Logger, LoggerConfig, LoggerProvider } from '../../shared/logging/logger.ts';

/**
 * Minimal browser Logger that delegates directly to `console.*`
 * and sends logs into the OpenTelemetry LoggerProvider, completely
 * removing the need for `pino` in the browser bundle.
 */
export class BrowserLoggerProvider implements LoggerProvider {
  private readonly config?: LoggerConfig;

  constructor(config?: LoggerConfig) {
    this.config = config;
  }

  get(): Logger {
    const level = this.config?.level ?? 'info';

    const severityMap: Record<string, SeverityNumber> = {
      trace: SeverityNumber.TRACE,
      debug: SeverityNumber.DEBUG,
      info: SeverityNumber.INFO,
      warn: SeverityNumber.WARN,
      error: SeverityNumber.ERROR,
      fatal: SeverityNumber.FATAL,
    };

    const wrap = (method: string): Logger[keyof Logger] => {
      const severity = severityMap[method] ?? SeverityNumber.UNSPECIFIED;

      return ((...args: unknown[]) => {
        if (!this.isLogLevelEnabled(level, method)) {
          return;
        }

        // Log to browser console directly for optimal devtools experience
        const consoleMethod = method === 'fatal' ? 'error' : method === 'trace' ? 'debug' : method;

        // eslint-disable-next-line no-console
        if (typeof console[consoleMethod as keyof Console] === 'function') {
          // eslint-disable-next-line no-console
          (console[consoleMethod as keyof Console] as (...a: unknown[]) => void)(...args);
        } else {
          // eslint-disable-next-line no-console
          console.log(...args);
        }

        // Emit to OTel logs
        const otelLogger = logs.getLogger('noemata-browser');
        const body = args
          .map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a)))
          .join(' ');

        otelLogger.emit({
          severityNumber: severity,
          severityText: method.toUpperCase(),
          body,
        });
      }) as Logger[keyof Logger];
    };

    return {
      trace: wrap('trace'),
      debug: wrap('debug'),
      info: wrap('info'),
      warn: wrap('warn'),
      error: wrap('error'),
      fatal: wrap('fatal'),
      child() {
        return this;
      },
      isLogLevelEnabled: (requestedLevel) => this.isLogLevelEnabled(level, requestedLevel),
    } as Logger;
  }

  private isLogLevelEnabled(configuredLevel: string, requestedLevel: string): boolean {
    const priority: Record<string, number> = {
      trace: 10,
      debug: 20,
      info: 30,
      warn: 40,
      error: 50,
      fatal: 60,
      silent: 70,
    };
    return (priority[requestedLevel] ?? 0) >= (priority[configuredLevel] ?? 0);
  }
}
