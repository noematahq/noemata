import { serve } from './serve.ts';

/**
 * Development entry point: serves the UI from source through Vite. Run from
 * source by `pnpm dev` (under the file watcher) — never bundled, so the build
 * toolchain stays out of the distributed server (`start_production.ts`).
 */
await serve({
  dev: true,
  createAssetServer: async (appRoot) => {
    const { createViteAssetServer } = await import('./assets/vite_asset_server.ts');
    return createViteAssetServer(appRoot);
  },
  sqlWorkerFilename: new URL(import.meta.resolve('@noemata/frames/server/db/sql_worker.ts')),
  telemetryWorkerFilename: new URL(
    import.meta.resolve('@noemata/workflows/server/emit/telemetry_worker.ts'),
  ),
  agentReadsFilename: new URL(import.meta.resolve('@noemata/noemata-api/api/agent/agent_reads.ts')),
});
