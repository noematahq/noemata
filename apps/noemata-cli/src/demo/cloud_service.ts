import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { ClickHouseCloudAPIError } from './demo_errors.ts';

/** The ClickHouse Cloud API. */
const CLOUD_API = 'https://api.clickhouse.cloud/v1';

/** Host names of ClickHouse Cloud services end with this suffix. */
const CLOUD_HOST_SUFFIX = '.clickhouse.cloud';

/** A ClickHouse Cloud service, found by the host name of one of its endpoints. */
export interface CloudService {
  readonly organizationId: string;
  readonly serviceId: string;
  /** The port of the service's `nativesecure` endpoint. */
  readonly nativePort: number | null;
}

interface CloudEndpoint {
  readonly protocol: string;
  readonly host: string;
  readonly port: number;
}

/** Whether `host` names a ClickHouse Cloud service. */
export function isClickHouseCloudHost(host: string): boolean {
  return host.endsWith(CLOUD_HOST_SUFFIX);
}

/**
 * Returns the service with an endpoint on `host` among the organizations the
 * API key `apiKey` can read, or `null` when none has one. Throws
 * {@link ClickHouseCloudAPIError} when the API refuses a request.
 */
export async function findCloudService(
  host: string,
  apiKey: BasicAuth,
  signal: AbortSignal,
): Promise<CloudService | null> {
  const organizations = await cloudGet<{ id: string }[]>('/organizations', apiKey, signal);
  const services = await Promise.all(
    organizations.map(async ({ id }) => ({
      organizationId: id,
      services: await cloudGet<{ id: string; endpoints?: CloudEndpoint[] }[]>(
        `/organizations/${id}/services`,
        apiKey,
        signal,
      ),
    })),
  );
  for (const { organizationId, services: list } of services) {
    for (const service of list) {
      const endpoints = service.endpoints ?? [];
      if (endpoints.some((endpoint) => endpoint.host === host)) {
        return {
          organizationId,
          serviceId: service.id,
          nativePort:
            endpoints.find((endpoint) => endpoint.protocol === 'nativesecure')?.port ?? null,
        };
      }
    }
  }
  return null;
}

/**
 * Returns the Prometheus endpoint of `service`. `filtered_metrics=true`
 * limits the response to the metrics that ClickHouse Cloud's own dashboards
 * use.
 */
export function cloudPrometheusEndpoint(service: CloudService): string {
  return `${CLOUD_API}/organizations/${service.organizationId}/services/${service.serviceId}/prometheus?filtered_metrics=true`;
}

async function cloudGet<T>(path: string, apiKey: BasicAuth, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${CLOUD_API}${path}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${apiKey.username}:${apiKey.password}`).toString('base64')}`,
    },
    signal,
  });
  if (!response.ok) {
    throw new ClickHouseCloudAPIError(path, response.status, await response.text());
  }
  return ((await response.json()) as { result: T }).result;
}
