import type { RunOptionsConfig } from './types.ts';

/** Log-level flags accepted by {@link run} and serialized by `noemata server`. */
export const LOG_LEVEL_OPTIONS = {
  debug: { type: 'boolean', default: false, description: 'Enable debug logging.' },
  trace: { type: 'boolean', default: false, description: 'Enable trace logging.' },
  silent: { type: 'boolean', default: false, description: 'Silence logger output.' },
} as const satisfies RunOptionsConfig;
