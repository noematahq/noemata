import * as clack from '@clack/prompts';
import { describe, expect, it, vi } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { resolveDevMode } from './resolve_launch_mode.ts';

describe('resolveDevMode', () => {
  it('uses development mode when a source launch is available', () => {
    expect(resolveDevMode(false, false, true)).toBe(true);
  });

  it('uses production mode when a source launch is unavailable', () => {
    expect(resolveDevMode(false, false, false)).toBe(false);
  });

  it('honours an explicit production mode inside a source checkout', () => {
    expect(resolveDevMode(false, true, true)).toBe(false);
  });

  it('rejects explicit development mode when source launch is unavailable', () => {
    const log = vi.spyOn(clack.log, 'error').mockImplementation(() => {});

    expect(() => resolveDevMode(true, false, false)).toThrow(GracefulExitError);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('monorepo root'));
  });

  it('rejects conflicting explicit modes', () => {
    const log = vi.spyOn(clack.log, 'error').mockImplementation(() => {});

    expect(() => resolveDevMode(true, true, true)).toThrow(GracefulExitError);
    expect(log).toHaveBeenCalledWith('Pass at most one of --dev / --prod.');
  });
});
