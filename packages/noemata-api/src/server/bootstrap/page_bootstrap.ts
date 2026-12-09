import type { IncomingMessage } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import type { AppConfigBase } from '@noemata/app-config/config/app/app_config_base.ts';
import { OTLP_PROXY_PATH } from '@noemata/specs/api/otlp/otlp_specs.ts';
import { mergeTelemetryConfig, type TelemetryConfig } from '@noemata/telemetry';
import { ATTR_NOEMATA_DEPLOYMENT_NAME } from '@noemata/telemetry/semconv';
import { validateWorkerPoolConfig } from '@noemata/workers/resolve_worker_kind.ts';
import { browserWorkerPoolConfig } from '@noemata/app-config/browser_worker_pool_config.ts';
import type { BootstrapData } from '../../shared/bootstrap/bootstrap_data.ts';
import { userIdFromRequest, userIdFromUsername } from '../resolve_user_id.ts';

/** Only the slice of the app config the bootstrap payload is built from. */
type BootstrapConfig = Pick<AppConfigBase, 'telemetry' | 'workers' | 'deployment'>;

/**
 * Returns the bootstrap data of one page. The data contains the deployment's
 * browser settings and `context`, the auth context that the page route built
 * for the request. `context` is `null` when the page has no auth context.
 */
export type PageBootstrap = (
  request: IncomingMessage | Http2ServerRequest,
  context: AuthContextResponse | null,
) => BootstrapData;

/**
 * Returns the function that builds the bootstrap data of the app's pages.
 * With an auth context, the user id is derived from the context's username.
 * Without one, the user id is derived from the request's Basic credentials.
 *
 * @throws when no browser tab can run with the browser pool config. The
 *   server does not start in that case.
 */
export function createPageBootstrap(
  config: BootstrapConfig,
  options: { otlpProxyEnabled: boolean },
): PageBootstrap {
  const baseData: BootstrapData = {
    telemetry: resolveBrowserTelemetryConfig(config, options.otlpProxyEnabled),
    workers: {
      enabled: config.workers.enabled !== false && config.workers.browser?.enabled !== false,
      kinds: config.workers.browser?.kinds ?? {},
      ...inlineBelowCells(
        config.workers.browser?.inline_below_cells ?? config.workers.inline_below_cells,
      ),
    },
  };
  // Every tab builds its worker pools from this data. A config that no pool
  // can run with throws here.
  validateWorkerPoolConfig(browserWorkerPoolConfig(baseData.workers), 'workers.browser');

  return (request, context) => {
    const userId =
      context === null ? userIdFromRequest(request) : userIdFromUsername(context.user.username);
    return {
      ...baseData,
      ...(userId === undefined ? {} : { user_id: userId }),
      ...(context === null ? {} : { auth_context: context }),
    };
  };
}

/**
 * Returns the browser's telemetry config. With the OTLP proxy enabled, the
 * collector address is replaced with the path of the same-origin proxy,
 * because the browser usually cannot reach the collector's address. The path
 * is root-relative because the page's origin is only available in the browser
 * (see `resolveEndpoint`).
 *
 * A collector set under `telemetry.browser` is kept, so a deployment can let
 * the browser send to a collector directly.
 */
function resolveBrowserTelemetryConfig(
  config: BootstrapConfig,
  otlpProxyEnabled: boolean,
): TelemetryConfig {
  const merged = mergeTelemetryConfig(config.telemetry, config.telemetry.browser);
  const telemetry: TelemetryConfig = {
    ...merged,
    attributes: { [ATTR_NOEMATA_DEPLOYMENT_NAME]: config.deployment.name, ...merged.attributes },
  };
  const hasExplicitBrowserCollector = config.telemetry.browser?.collector?.hosts !== undefined;
  if (!otlpProxyEnabled || hasExplicitBrowserCollector) {
    return telemetry;
  }
  return {
    ...telemetry,
    collector: { ...telemetry.collector, hosts: OTLP_PROXY_PATH },
  };
}

/** Returns an object with the configured browser threshold, or an empty object when the browser's default applies. */
function inlineBelowCells(value: number | undefined): { inline_below_cells?: number } {
  return value === undefined ? {} : { inline_below_cells: value };
}
