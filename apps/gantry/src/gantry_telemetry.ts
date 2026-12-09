import type { RunTelemetry } from '@noemata/app-bootstrap/types.ts';

/** `service.name` of gantry command processes. */
export const GANTRY_SERVICE_NAME = 'gantry';

/** Runs a gantry command in a `gantry` span under the caller's trace context. */
export const GANTRY_TELEMETRY: RunTelemetry = {
  serviceName: GANTRY_SERVICE_NAME,
  trace: { environment: { span: 'gantry' } },
};
