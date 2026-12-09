import type { Resource } from '@opentelemetry/resources';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_NOEMATA_BUILD_ID,
  ATTR_NOEMATA_DEPLOYMENT_NAME,
  ATTR_NOEMATA_ROLE,
} from '../semconv.ts';
import type { NoemataRole } from './telemetry_config.ts';
import { setResourceIdentity } from './resource_identity.ts';

/** Default resource attributes for server-side telemetry. */
const SERVER_DEFAULTS: Record<string, string> = {
  [ATTR_SERVICE_NAME]: 'noemata-server',
  [ATTR_SERVICE_NAMESPACE]: 'noemata',
};

/** Default resource attributes for browser-side telemetry. */
const BROWSER_DEFAULTS: Record<string, string> = {
  [ATTR_SERVICE_NAME]: 'noemata-client',
  [ATTR_SERVICE_NAMESPACE]: 'noemata',
};

type ResourceTarget = 'server' | 'browser';

export interface TelemetryResourceOptions {
  /** Value for the semconv `service.version` resource attribute. */
  serviceVersion?: string;
  /** Git commit SHA stamped at build time; emitted as `noemata.build.id`. */
  buildId?: string;
  /** Value for the semconv `deployment.environment.name` resource attribute. */
  environment?: string;
  /** Deployment role; emitted as `noemata.role`. Server resources only. */
  role?: NoemataRole;
}

/**
 * Build an OTel {@link Resource} from user-provided attributes merged
 * on top of sensible defaults. User attributes always win.
 *
 * Every resource gets a semconv `service.instance.id` — a fresh UUID per
 * process (server) or page load (browser) — so concurrent instances of the
 * same service stay distinguishable without relying on host/pid heuristics.
 */
export function createTelemetryResource(
  target: ResourceTarget,
  userAttributes?: Record<string, unknown>,
  options?: TelemetryResourceOptions,
): Resource {
  const defaults = target === 'server' ? SERVER_DEFAULTS : BROWSER_DEFAULTS;
  const merged: Record<string, string> = {
    ...defaults,
    [ATTR_SERVICE_INSTANCE_ID]: crypto.randomUUID(),
  };
  if (options?.serviceVersion) {
    merged[ATTR_SERVICE_VERSION] = options.serviceVersion;
  }
  if (options?.buildId) {
    merged[ATTR_NOEMATA_BUILD_ID] = options.buildId;
  }
  if (options?.environment) {
    merged[ATTR_DEPLOYMENT_ENVIRONMENT_NAME] = options.environment;
  }
  if (target === 'server' && options?.role) {
    merged[ATTR_NOEMATA_ROLE] = options.role;
  }
  if (userAttributes) {
    for (const [key, value] of Object.entries(userAttributes)) {
      if (value !== undefined && value !== null) {
        merged[key] = String(value);
      }
    }
  }
  setResourceIdentity({
    serviceName: merged[ATTR_SERVICE_NAME]!,
    instanceId: merged[ATTR_SERVICE_INSTANCE_ID]!,
    environment: merged[ATTR_DEPLOYMENT_ENVIRONMENT_NAME] ?? null,
    deployment: merged[ATTR_NOEMATA_DEPLOYMENT_NAME] ?? null,
  });
  return resourceFromAttributes(merged);
}
