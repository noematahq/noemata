import { describe, expect, it } from 'vitest';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import { forwardFlags } from './forward_flags.ts';

const OPTIONS = {
  defaultsOn: { type: 'boolean', default: true },
  defaultsOff: { type: 'boolean', default: false },
  triState: { type: 'boolean' },
  text: { type: 'string' },
} satisfies RunOptionsConfig;

describe('forwardFlags', () => {
  it('forwards only what differs from the declared default', () => {
    expect(
      forwardFlags(OPTIONS, {
        defaultsOn: false,
        defaultsOff: true,
        triState: true,
        text: 'ignored',
      }),
    ).toEqual(['--no-defaultsOn', '--defaultsOff', '--triState']);
  });

  it('drops values sitting at their default, and flags never passed at all', () => {
    // `--skills` and friends are tri-state: unset means "defer to the project's
    // integrations.* config". Spelling an unset flag out would turn
    // every run into an override.
    expect(forwardFlags(OPTIONS, { defaultsOn: true, defaultsOff: false })).toEqual([]);
    expect(forwardFlags(OPTIONS, {})).toEqual([]);
  });

  it('forwards a tri-state flag once it is passed', () => {
    expect(forwardFlags(OPTIONS, { triState: false })).toEqual(['--no-triState']);
  });
});
