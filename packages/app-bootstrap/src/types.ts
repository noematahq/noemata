import type { Logger } from '@noemata/telemetry/logger';
import type { DevelopmentContext } from '@noemata/workspace/development_context.ts';
import type { ServerLogger } from '@noemata/telemetry/server';

export interface RunOptionConfig {
  type: 'string' | 'boolean';
  short?: string;
  multiple?: boolean;
  default?: string | boolean | string[] | boolean[];
  /** Description shown by `--help`. */
  description?: string;
}

export type RunOptionsConfig = Record<string, RunOptionConfig>;

/** Telemetry settings applied by the application bootstrap runner. */
export interface RunTelemetry {
  /** Default `service.name` of the telemetry resource. */
  serviceName: string;
  /**
   * `environment` runs the callback in a span named `span`, parented to the
   * W3C context in `TRACEPARENT` and `TRACESTATE`. During the callback, both
   * variables contain that span's context for child processes. If telemetry
   * does not export spans, the callback runs without a span and both variables
   * retain their inherited values. `new` removes both variables before the
   * callback runs.
   */
  trace: { environment: { span: string } } | 'new';
  /**
   * Returns resource attributes before telemetry starts. They override
   * development defaults, and telemetry config attributes override them.
   */
  attributes?: (logger: Logger) => Promise<Record<string, string>>;
}

export interface RunConfig<O extends RunOptionsConfig = RunOptionsConfig> {
  /** Process telemetry settings. */
  telemetry: RunTelemetry;
  /** One-line usage string for `--help`, e.g. `"noemata compose up [--detach]"`. */
  usage?: string;
  /** Longer description shown above the option list. */
  description?: string;
  options?: O;
  /** Arguments to parse; defaults to process.argv.slice(2). Use [] when the callback owns parsing. */
  args?: string[];
  allowPositionals?: boolean;
  strict?: boolean;
  /** Mirrors `node:util` parseArgs's `tokens` flag. */
  tokens?: boolean;
  /** Mirrors `node:util` parseArgs's `allowNegative` flag (Node ≥ 22.4). */
  allowNegative?: boolean;
}

type ValueType<O extends RunOptionConfig> = O extends { multiple: true }
  ? O['type'] extends 'boolean'
    ? boolean[]
    : string[]
  : O['type'] extends 'boolean'
    ? boolean
    : string;

type ParsedValues<O extends RunOptionsConfig> = {
  [K in keyof O]: O[K] extends { default: string | boolean | string[] | boolean[] }
    ? ValueType<NonNullable<O[K]>>
    : ValueType<NonNullable<O[K]>> | undefined;
};

interface DefaultValues {
  debug: boolean;
  trace: boolean;
  silent: boolean;
  help: boolean;
}

export interface ParsedArgs<O extends RunOptionsConfig> {
  values: ParsedValues<O> & DefaultValues;
  positionals: string[];
}

interface RunCallbackResources<O extends RunOptionsConfig = RunOptionsConfig> {
  /** Aborts when process shutdown starts, including SIGINT and SIGTERM. */
  signal: AbortSignal;
  /** Source checkout metadata; null for published processes or outside the monorepo. */
  development: DevelopmentContext | null;
  logger: ServerLogger;
  args: ParsedArgs<O>;
  /** The resource attributes telemetry runs under, or `null` when telemetry is disabled. */
  resourceAttributes: Record<string, unknown> | null;
}

export interface RunCallback<O extends RunOptionsConfig = RunOptionsConfig> {
  (resources: RunCallbackResources<O>): Promise<void>;
}
