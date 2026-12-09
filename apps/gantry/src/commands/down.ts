import { run } from '@noemata/app-bootstrap/run.ts';
import { CONFIG_OPTION, loadGantryConfig, resolveConfigPath } from '../config/load_config.ts';
import { PRODUCTS } from '../products/registry.ts';
import { runtimeDir } from '../products/runtime.ts';
import { GANTRY_TELEMETRY } from '../gantry_telemetry.ts';

/** Shown by both `gantry --help` and `gantry down --help`. */
export const DOWN_DESCRIPTION = 'Stop the products and tear down their resources.';

export async function runDown(): Promise<void> {
  await run(
    async ({ args, logger }) => {
      const configPath = resolveConfigPath(process.cwd(), args.values.config);
      const config = await loadGantryConfig(configPath);

      // Tear down products concurrently and log each failure independently.
      const outcomes = await Promise.allSettled(
        config.products.map((product) => PRODUCTS[product].down(runtimeDir(configPath, product))),
      );
      outcomes.forEach((outcome, index) => {
        const product = config.products[index];
        if (outcome.status === 'fulfilled') {
          logger.info(`[${product}] stopped`);
        } else {
          logger.error(`[${product}] down failed: ${outcome.reason}`);
        }
      });
    },
    {
      telemetry: GANTRY_TELEMETRY,
      usage: 'gantry down [--config <path>]',
      description: DOWN_DESCRIPTION,
      options: CONFIG_OPTION,
    },
  );
}
