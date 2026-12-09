import type { DevelopmentContext } from '@noemata/workspace/development_context.ts';
import { loadConfig, type AppConfig } from '@noemata/app-config/load/load.ts';
import type { ServerLogger } from '@noemata/telemetry/server';
import { getNoemataConfigSources } from '@noemata/app-config/config_files.ts';
import { run } from './run.ts';
import type { ParsedArgs, RunConfig, RunOptionsConfig } from './types.ts';

interface RunWithAppConfigResources<O extends RunOptionsConfig = RunOptionsConfig> {
  /** Aborts when process shutdown starts. */
  signal: AbortSignal;
  /** Source checkout metadata; null for published processes or outside the monorepo. */
  development: DevelopmentContext | null;
  logger: ServerLogger;
  args: ParsedArgs<O>;
  config: AppConfig;
  /** The telemetry handle's resource attributes; `null` when telemetry is disabled. */
  resourceAttributes: Record<string, unknown> | null;
}

export interface RunWithAppConfigCallback<O extends RunOptionsConfig = RunOptionsConfig> {
  (resources: RunWithAppConfigResources<O>): Promise<void>;
}

/** {@link RunConfig} with resource attributes derived from the loaded {@link AppConfig}. */
export type RunWithAppConfigConfig<O extends RunOptionsConfig> = RunConfig<O> & {
  /** Returns resource attributes from the app config before telemetry starts. */
  appConfigAttributes?: (config: AppConfig) => Record<string, string>;
};

/**
 * Loads the app config and telemetry settings from the same sources, then
 * calls the callback with the config, parsed arguments, logger, and resource
 * attributes. The app config loads once before telemetry starts.
 */
export function runWithAppConfig<O extends RunOptionsConfig>(
  cb: RunWithAppConfigCallback<O>,
  { appConfigAttributes, ...config }: RunWithAppConfigConfig<O>,
): Promise<void> {
  let appConfig: AppConfig | null = null;
  return run<O>(
    async ({ logger, args, resourceAttributes, signal, development }) => {
      if (appConfig === null) {
        throw new Error('The app config loads before telemetry starts.');
      }
      await cb({ logger, args, config: appConfig, resourceAttributes, signal, development });
    },
    {
      ...config,
      telemetry: {
        ...config.telemetry,
        attributes: async (logger) => {
          appConfig = await loadConfig({
            env: process.env,
            sources: getNoemataConfigSources(),
            logger,
          });
          return {
            ...(await config.telemetry.attributes?.(logger)),
            ...appConfigAttributes?.(appConfig),
          };
        },
      },
    },
  );
}
