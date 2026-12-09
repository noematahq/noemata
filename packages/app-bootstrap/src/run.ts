import { format, parseArgs, type ParseArgsConfig } from 'node:util';
import exitHook, { gracefulExit } from 'exit-hook';
import { isAbortError } from '@noemata/std/abort.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import {
  BufferedLogger,
  initServerTelemetry,
  onShutdown,
  clearEnvironmentTrace,
  runInEnvironmentTrace,
  type ServerTelemetryHandle,
} from '@noemata/telemetry/server';
import type { Span } from '@noemata/telemetry';
import { ATTR_PROCESS_EXIT_CODE } from '@noemata/telemetry/semconv';
import { getNoemataConfigSources } from '@noemata/app-config/config_files.ts';
import { LOG_LEVEL_ENV } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { loadServerTelemetryConfig } from '@noemata/app-config/load/load_server_telemetry_config.ts';
import { detectDevelopmentContext } from '@noemata/workspace/development_context.ts';
import { isParseArgsError } from '@noemata/std/server/parse_args_error.ts';
import { developmentTelemetryDefaults } from './development_telemetry.ts';
import { LOG_LEVEL_OPTIONS } from './log_level_options.ts';
import { reportUsageError } from './report_usage_error.ts';
import { printHelp } from './print_help.ts';
import type {
  ParsedArgs,
  RunCallback,
  RunConfig,
  RunOptionConfig,
  RunOptionsConfig,
} from './types.ts';

const DEFAULT_OPTIONS = {
  ...LOG_LEVEL_OPTIONS,
  help: {
    type: 'boolean',
    short: 'h',
    default: false,
    description: 'Show this help message and exit.',
  },
} as const satisfies RunOptionsConfig;

/**
 * Parse CLI arguments, initialize server telemetry from Noemata config, and
 * call `cb` with the logger, parsed arguments, and process lifetime signal. Use `runWithAppConfig` from
 * `@noemata/app-bootstrap/run_with_app_config.ts` when the command needs the full `AppConfig`.
 */
export async function run<O extends RunOptionsConfig>(
  cb: RunCallback<O>,
  config: RunConfig<O>,
): Promise<void> {
  const mergedOptions: RunOptionsConfig = { ...DEFAULT_OPTIONS, ...(config.options ?? {}) };

  let argsResult: ReturnType<typeof parseArgs>;
  try {
    argsResult = parseArgs({
      args: config.args ?? process.argv.slice(2),
      allowPositionals: config.allowPositionals,
      strict: config.strict,
      tokens: config.tokens,
      // `allowNegative` was added in Node 22.4 but `@types/node` may not
      // surface it yet; cast through unknown when present.
      ...(config.allowNegative !== undefined ? { allowNegative: config.allowNegative } : {}),
      options: toParseArgsOptions(mergedOptions),
    } as ParseArgsConfig);
  } catch (error) {
    // Convert parseArgs TypeErrors into command usage errors without exposing
    // Node's internal stack trace.
    if (!isParseArgsError(error)) {
      throw error;
    }
    reportUsageError(error.message, config.usage);
    gracefulExit(1);
    return;
  }

  const builtinValues = argsResult.values as {
    debug?: boolean;
    trace?: boolean;
    silent?: boolean;
    help?: boolean;
  };

  if (builtinValues.help) {
    printHelp({
      usage: config.usage,
      description: config.description,
      options: mergedOptions,
    });
    gracefulExit(0);
    return;
  }

  // Use the standard config override so `--debug` and `--trace` set the level
  // for both this logger and the `AppConfig` loaded by `runWithAppConfig`.
  const logLevelOverride = builtinValues.debug
    ? 'debug'
    : builtinValues.trace
      ? 'trace'
      : undefined;
  if (logLevelOverride) {
    process.env[LOG_LEVEL_ENV] = logLevelOverride;
  }

  const bufferedLogger = new BufferedLogger();
  const lifetime = new AbortController();
  const finished = Promise.withResolvers<void>();

  // exit-hook otherwise exits with 0 on beforeExit, ignoring process.exitCode.
  process.prependOnceListener('beforeExit', () => gracefulExit(Number(process.exitCode ?? 0)));
  exitHook(() => lifetime.abort());
  let telemetry: ServerTelemetryHandle | null = null;
  onShutdown(async () => {
    await finished.promise;
    await telemetry?.shutdown();
  });

  try {
    const development = detectDevelopmentContext(
      new URL(import.meta.url).pathname.endsWith('.ts') ? import.meta.dirname : null,
    );
    const defaults = developmentTelemetryDefaults(development);
    defaults.attributes = {
      ...defaults.attributes,
      'service.name': config.telemetry.serviceName,
      ...(await config.telemetry.attributes?.(bufferedLogger)),
    };
    const telemetryConfig = await loadServerTelemetryConfig({
      sources: getNoemataConfigSources(),
      defaults,
      logger: bufferedLogger,
    });

    telemetry = await initServerTelemetry(telemetryConfig);
    bufferedLogger.attach(telemetry.logger);

    lifetime.signal.throwIfAborted();

    const resources = {
      signal: lifetime.signal,
      development,
      logger: telemetry.logger,
      args: argsResult as ParsedArgs<O>,
      resourceAttributes: telemetry.resourceAttributes,
    };
    const { trace } = config.telemetry;
    if (trace === 'new') {
      clearEnvironmentTrace();
      await cb(resources);
    } else if (telemetry.exportsTraces) {
      await runInEnvironmentTrace(trace.environment.span, (span) =>
        recordExitCode(span, lifetime.signal, () => cb(resources)),
      );
    } else {
      // A span that is never exported would leave child processes with a
      // missing parent, so they keep the inherited context.
      await cb(resources);
    }
  } catch (error) {
    // Telemetry initialization can fail before the buffered logger has a sink.
    // Flush buffered records before handling the error.
    bufferedLogger.flushToConsole();

    const exitCode = exitCodeForError(error, lifetime.signal);
    if (exitCode === null) {
      return;
    }
    if (!GracefulExitError.is(error)) {
      bufferedLogger.fatal(format(error));
    }
    gracefulExit(exitCode);
  } finally {
    finished.resolve();
  }
}

/**
 * Runs `fn` and sets `process.exit.code` on `span` to the exit code the process
 * will exit with.
 */
async function recordExitCode(
  span: Span,
  signal: AbortSignal,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const exitCode = exitCodeForError(error, signal);
    if (exitCode !== null) {
      span.setAttribute(ATTR_PROCESS_EXIT_CODE, exitCode);
    }
    throw error;
  }
  span.setAttribute(ATTR_PROCESS_EXIT_CODE, Number(process.exitCode ?? 0));
}

/**
 * Exit code for an error thrown by the callback, or `null` when process
 * shutdown aborted the callback.
 */
function exitCodeForError(error: unknown, signal: AbortSignal): number | null {
  if (signal.aborted && isAbortError(error)) {
    return null;
  }
  if (GracefulExitError.is(error)) {
    return error.exitCode;
  }
  const exitCode = Number(process.exitCode ?? 1);
  return exitCode === 0 ? 1 : exitCode;
}

function toParseArgsOptions(options: RunOptionsConfig): ParseArgsConfig['options'] {
  const out: Record<string, Omit<RunOptionConfig, 'description'>> = {};
  for (const [name, opt] of Object.entries(options)) {
    const { description: _description, ...rest } = opt;
    out[name] = rest;
  }
  return out as ParseArgsConfig['options'];
}
