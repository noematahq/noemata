import { run } from '@noemata/app-bootstrap/run.ts';
import { CONFIG_OPTION, loadGantryConfig, resolveConfigPath } from '../config/load_config.ts';
import { PRODUCTS } from '../products/registry.ts';
import { runtimeDir } from '../products/runtime.ts';
import { readState } from '../products/state.ts';
import { GANTRY_TELEMETRY } from '../gantry_telemetry.ts';

/** Shown by both `gantry --help` and `gantry status --help`. */
export const STATUS_DESCRIPTION = 'Show whether each product is up and reachable.';

export async function runStatus(): Promise<void> {
  await run(
    async ({ args, logger }) => {
      const configPath = resolveConfigPath(process.cwd(), args.values.config);
      const config = await loadGantryConfig(configPath);
      const origins = readState(configPath)?.origins ?? {};

      // Probe products concurrently and log results in config order.
      const statuses = await Promise.all(
        config.products.map((product) => PRODUCTS[product].status(runtimeDir(configPath, product))),
      );
      config.products.forEach((product, index) => {
        const status = statuses[index];
        const origin = origins[product];
        logger.info(
          `[${product}] ${status.running ? 'up' : 'down'} — ${status.detail}${origin ? ` (${origin})` : ''}`,
        );
      });
    },
    {
      telemetry: GANTRY_TELEMETRY,
      usage: 'gantry status [--config <path>]',
      description: STATUS_DESCRIPTION,
      options: CONFIG_OPTION,
    },
  );
}
