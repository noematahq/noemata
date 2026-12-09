import { mergeConfig } from 'vitest/config';
import config from './vitest.config.base.ts';

export default mergeConfig(config, {
  test: {
    include: ['**/*.integration.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/!(*.integration).test.{ts,tsx}'],
    // Opt back into per-file isolation (the base turns it off). The chDB engine
    // caches a process-local `Session` per worker keyed by id; sharing it across
    // files in a worker would couple their database state, so each integration
    // file gets a fresh worker.
    isolate: true,
  },
});
