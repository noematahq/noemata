import type { DevelopmentContext } from '@noemata/workspace/development_context.ts';
import type { TelemetryConfig } from '@noemata/telemetry';
import { ATTR_NOEMATA_WORKTREE_NAME } from '@noemata/telemetry/semconv';

/** Resource identity defaults derived from the process's source checkout. */
export function developmentTelemetryDefaults(
  development: DevelopmentContext | null,
): TelemetryConfig {
  return {
    environment: development === null ? 'production' : 'development',
    attributes:
      development?.worktreeName == null
        ? {}
        : {
            [ATTR_NOEMATA_WORKTREE_NAME]: development.worktreeName,
          },
  };
}
