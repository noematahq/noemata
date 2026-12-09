import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';

/** Shared `--no-overrides` flag for `validate` and `run`. */
export const OVERLAY_FLAG_OPTIONS = {
  overrides: {
    type: 'boolean',
    default: true,
    description:
      'Apply the `*.overrides.*` files beside each frame. Use --no-overrides to skip them.',
  },
} satisfies RunOptionsConfig;
