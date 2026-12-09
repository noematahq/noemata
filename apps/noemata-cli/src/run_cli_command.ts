import * as clack from '@clack/prompts';
import { run } from '@noemata/app-bootstrap/run.ts';
import {
  runWithAppConfig,
  type RunWithAppConfigCallback,
} from '@noemata/app-bootstrap/run_with_app_config.ts';
import type {
  RunCallback,
  RunConfig,
  RunOptionsConfig,
  RunTelemetry,
} from '@noemata/app-bootstrap/types.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { IntegrationSettingsError } from './integrations/settings_errors.ts';

/** `service.name` of `noemata` command processes. */
export const CLI_SERVICE_NAME = 'noemata-cli';

const CLI_TELEMETRY: RunTelemetry = {
  serviceName: CLI_SERVICE_NAME,
  trace: { environment: { span: 'noemata' } },
};

type CLICommandConfig<O extends RunOptionsConfig> = Omit<RunConfig<O>, 'telemetry'>;

/**
 * Runs a `noemata` command with `run`. The command reports
 * `service.name = noemata-cli` and runs in a `noemata` span under the caller's
 * trace context. An {@link IntegrationSettingsError} prints its message and
 * exits 1.
 */
export function runCLICommand<O extends RunOptionsConfig>(
  cb: RunCallback<O>,
  config: CLICommandConfig<O>,
): Promise<void> {
  return run(reportingSettingsErrors(cb), { ...config, telemetry: CLI_TELEMETRY });
}

/** {@link runCLICommand} with the full Noemata `AppConfig`. */
export function runCLICommandWithAppConfig<O extends RunOptionsConfig>(
  cb: RunWithAppConfigCallback<O>,
  config: CLICommandConfig<O>,
): Promise<void> {
  return runWithAppConfig(reportingSettingsErrors(cb), { ...config, telemetry: CLI_TELEMETRY });
}

/**
 * Runs a command and reports an invalid entry under `integrations.installed`
 * by printing its failing paths and exiting with status 1.
 */
export function reportingSettingsErrors<R>(cb: (resources: R) => Promise<void>) {
  return async (resources: R): Promise<void> => {
    try {
      await cb(resources);
    } catch (error) {
      if (!IntegrationSettingsError.is(error)) {
        throw error;
      }
      clack.log.error(error.message);
      throw new GracefulExitError(1);
    }
  };
}
