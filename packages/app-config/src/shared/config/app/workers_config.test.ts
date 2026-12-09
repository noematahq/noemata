import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { workersConfigSchema } from './workers_config.ts';

it.each([
  [
    {
      enabled: true,
      server: {
        kinds: { sql: { max_old_generation_size_mb: 64, max_young_generation_size_mb: 16 } },
      },
      browser: { enabled: true, kinds: { sql: { max_threads: 2 } } },
    },
    true,
  ],
  [{ enabled: false, server: {}, browser: {} }, true],
  [{ kinds: {} }, false],
  [{ browser: { kinds: { sql: { max_old_generation_size_mb: 64 } } } }, false],
  [{ browser: { kinds: { sql: { max_young_generation_size_mb: 16 } } } }, false],
  [{ server: { kinds: { sql: { max_young_generation_size_mb: 0 } } } }, false],
  [{ server: { kinds: { sql: { max_young_generation_size_mb: 1.5 } } } }, false],
  [{ server: { kinds: { sql: { max_threads: 0 } } } }, false],
])('validates platform configuration %j', (config, valid) => {
  expect(createValidatorFromSchema(workersConfigSchema).validate(config).valid).toBe(valid);
});
