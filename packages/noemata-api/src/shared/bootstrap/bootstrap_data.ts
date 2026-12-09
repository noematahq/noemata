import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import type { TelemetryConfig } from '@noemata/telemetry';
import type { WorkerPoolConfig } from '@noemata/workers/worker_pool_types.ts';
import type { WorkerBackendBrowserOptions } from '@noemata/workers/worker_pool_backend.ts';

/** Browser startup data injected into the HTML shell by the HTTP server. */
export interface BootstrapData {
  telemetry?: TelemetryConfig;
  /** The tab's pools; `inline_below_cells` is set when the config sets one for the browser. */
  workers?: WorkerPoolConfig<WorkerBackendBrowserOptions> & { inline_below_cells?: number };
  /** SHA-256 hash of the authenticated username; absent for anonymous sessions. */
  user_id?: string;
  /**
   * The response of `/internal/auth/context` for the request's credentials.
   * The page builds its workspace from it without requesting that route.
   * Absent when the server builds no auth context for the request, such as a
   * request without a login when `api.authentication` requires one.
   */
  auth_context?: AuthContextResponse;
}

/** Global key used for the injected `<script>` variable. */
export const BOOTSTRAP_DATA_KEY = '__NOEMATA__';
