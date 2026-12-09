import type { FastifyInstance } from 'fastify';
import type { AppShell } from '@noemata/noemata-api/api/app_shell_fallback.ts';

/**
 * How the UI's client assets reach the browser. The two implementations are the
 * only difference between the development and production servers: Vite compiles
 * on demand (`vite_asset_server.ts`), production serves the prebuilt output
 * (`static_asset_server.ts`).
 *
 * The split is what keeps the build toolchain out of the production bundle —
 * `@fastify/vite` pulls in Vite, Rolldown, LightningCSS and esbuild, none of
 * which a server serving prebuilt files has any use for.
 */
export interface AssetServer {
  /** Returns the SPA shell for client-routed URLs. `serve` passes it to `createAPIServer`. */
  readonly appShell: AppShell;
  /** Registers the plugin that serves the client assets themselves. */
  register(root: FastifyInstance): Promise<void>;
}
