import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { openBrowser } from '../../util/open_browser.ts';
import { waitForTelemetryTable } from '../clickhouse/telemetry_ready.ts';
import type { ServerBinding } from './server_binding.ts';

/** Bind addresses that mean "every interface" — not something to put in a URL. */
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '']);

/**
 * The URL the locally-managed Noemata UI serves on, from the binding the server
 * will actually use. A wildcard bind address is reported as `localhost`: it is
 * where the user's browser reaches this host, and `http://0.0.0.0:3210` is not.
 */
export function getLocalServerUrl(server: ServerBinding): string {
  const host = WILDCARD_HOSTS.has(server.hostname) ? 'localhost' : server.hostname;
  const authority = host.includes(':') ? `[${host}]` : host;
  return `${server.scheme}://${authority}:${server.port}`;
}

/**
 * Announce the running UI once it's ready: always log where it's reachable, and
 * when {@link open} is set, open it in the default browser. A no-op when there's
 * no local UI to announce ({@link server} is `null`).
 *
 * When opening, first waits (best-effort) for the collector to have created the
 * `otel_logs` table via {@link waitForTelemetryTable}, so the first dashboards
 * render data rather than a wall of "table doesn't exist" errors.
 */
export async function announceUI(
  options: { project: Project; logger: Logger; server: ServerBinding | null; open: boolean },
  signal?: AbortSignal,
): Promise<void> {
  const { project, logger, server, open } = options;
  if (!server) {
    return;
  }
  const serverUrl = getLocalServerUrl(server);
  if (open) {
    await waitForTelemetryTable(project, logger, signal);
    clack.log.info(`Opening Noemata at ${serverUrl}`);
    openBrowser(serverUrl);
  } else {
    clack.log.info(`Noemata is running at ${serverUrl}`);
  }
}
