import { serve } from './serve.ts';

/**
 * Production entry point: serves the prebuilt client from disk. This is what
 * `build_server.ts` bundles into `.build/server/start.mjs` — the artifact
 * `noemata compose up --prod` spawns and the published package vendors.
 */
await serve({
  dev: false,
  createAssetServer: async (appRoot) => {
    const { createStaticAssetServer } = await import('./assets/static_asset_server.ts');
    return createStaticAssetServer(appRoot);
  },
  sqlWorkerFilename: new URL('./sql_worker.mjs', import.meta.url),
  telemetryWorkerFilename: new URL('./telemetry_worker.mjs', import.meta.url),
  agentReadsFilename: new URL('./agent_reads.mjs', import.meta.url),
});
