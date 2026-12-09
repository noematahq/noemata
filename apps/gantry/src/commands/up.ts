import getPort from 'get-port';
import { run } from '@noemata/app-bootstrap/run.ts';
import { type GantryOrigins } from '../config/gantry_config.ts';
import { CONFIG_OPTION, loadGantryConfig, resolveConfigPath } from '../config/load_config.ts';
import type { ProductContext } from '../products/product.ts';
import { PRODUCTS } from '../products/registry.ts';
import { resolveClickHouseTarget, runtimeDir } from '../products/runtime.ts';
import { ensureMkcertCATrusted } from '../products/tls.ts';
import { writeState } from '../products/state.ts';
import { GANTRY_SERVICE_NAME } from '../gantry_telemetry.ts';

/** Shown by both `gantry --help` and `gantry up --help`. */
export const UP_DESCRIPTION = 'Start the configured products in prod behind h2.';

export async function runUp(): Promise<void> {
  await run(
    async ({ args, logger }) => {
      const configPath = resolveConfigPath(process.cwd(), args.values.config);
      const config = await loadGantryConfig(configPath);
      const ch = resolveClickHouseTarget(config.clickhouse);
      ensureMkcertCATrusted();

      const origins: GantryOrigins = {};
      // `getPort` checks whether a port is free but does not reserve it.
      // Starting products sequentially prevents them from receiving the same port.
      for (const product of config.products) {
        const port =
          config.ports?.[product] ?? (await getPort({ port: PRODUCTS[product].preferredPort }));
        const ctx: ProductContext = {
          product,
          port,
          ch,
          runtimeDir: runtimeDir(configPath, product),
          log: (message) => logger.info(`[${product}] ${message}`),
        };
        try {
          const handle = await PRODUCTS[product].up(ctx);
          origins[product] = handle.origin;
          logger.info(`[${product}] ready: ${handle.origin}`);
        } catch (error) {
          logger.error(
            `[${product}] failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const stateFile = writeState(configPath, { origins, updatedAtMs: Date.now() });
      logger.info(`Wrote origins to ${stateFile}. Run \`gantry bench\` to benchmark.`);
    },
    {
      telemetry: { serviceName: GANTRY_SERVICE_NAME, trace: 'new' },
      usage: 'gantry up [--config <path>]',
      description: UP_DESCRIPTION,
      options: CONFIG_OPTION,
    },
  );
}
