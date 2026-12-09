export interface LogRecord {
  [x: string]: string | number | boolean | null | undefined;
}

export interface LogMethod {
  (message: string, ...args: unknown[]): void;
  (record: LogRecord, message: string, ...args: unknown[]): void;
  (callback: () => string): void;
  (record: LogRecord, callback: () => string): void;
  (error: Error): void;
  (error: Error, message: string, ...args: unknown[]): void;
  (record: LogRecord, error: Error): void;
}

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface Logger {
  trace: LogMethod;
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
  fatal: LogMethod;
  child(record?: LogRecord): Logger;
  child(name: string): Logger;
  isLogLevelEnabled(level: LogLevel): boolean;
}

export interface LoggerConfig {
  level?: LogLevel;
}

export interface LoggerProvider {
  get(): Logger;
}
