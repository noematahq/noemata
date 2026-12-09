/** The part of the telemetry resource other signals repeat: which service, which instance, and where it is deployed. */
export interface ResourceIdentity {
  serviceName: string;
  instanceId: string;
  /** `deployment.environment.name`; `null` when the resource names no environment. */
  environment: string | null;
  /** `noemata.deployment.name`; `null` when the resource has no deployment name, as in a CLI process. */
  deployment: string | null;
}

let identity: ResourceIdentity | undefined;

/** Recorded by `createTelemetryResource`; one resource per process or page. */
export function setResourceIdentity(next: ResourceIdentity): void {
  identity = next;
}

/**
 * The service name and instance id of this process's telemetry resource, or
 * `undefined` before a resource was created (telemetry disabled or not yet
 * initialized). Lets a value that leaves the OTel pipeline — a ClickHouse
 * `log_comment` — name the instance it came from, so a `system.query_log` row
 * joins back to the instance's spans and metrics.
 */
export function getResourceIdentity(): ResourceIdentity | undefined {
  return identity;
}
