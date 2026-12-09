import type { RunTelemetry } from '@noemata/app-bootstrap/types.ts';

/** `service.name` of dev-cli script processes. */
export const DEV_CLI_SERVICE_NAME = 'noemata-dev-cli';

/** Runs a dev-cli script in a `dev-cli` span under the caller's trace context. */
export const DEV_CLI_TELEMETRY: RunTelemetry = {
  serviceName: DEV_CLI_SERVICE_NAME,
  trace: { environment: { span: 'dev-cli' } },
};
