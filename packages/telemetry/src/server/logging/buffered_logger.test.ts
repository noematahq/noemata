import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../shared/logging/logger.ts';
import { BufferedLogger } from './buffered_logger.ts';

function createMockLogger(): Logger & { calls: Array<{ level: string; args: unknown[] }> } {
  const calls: Array<{ level: string; args: unknown[] }> = [];

  const createMethod = (level: string) =>
    ((...args: unknown[]) => {
      calls.push({ level, args });
    }) as Logger[keyof Logger];

  return {
    trace: createMethod('trace'),
    debug: createMethod('debug'),
    info: createMethod('info'),
    warn: createMethod('warn'),
    error: createMethod('error'),
    fatal: createMethod('fatal'),
    child() {
      return this;
    },
    isLogLevelEnabled() {
      return true;
    },
    calls,
  } as Logger & { calls: Array<{ level: string; args: unknown[] }> };
}

describe('BufferedLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('buffers log calls before attach', () => {
    const buffered = new BufferedLogger();
    buffered.info('first');
    buffered.warn('second');

    const mock = createMockLogger();
    buffered.attach(mock);

    expect(mock.calls).toEqual([
      { level: 'info', args: ['first'] },
      { level: 'warn', args: ['second'] },
    ]);
  });

  it('proxies calls after attach', () => {
    const buffered = new BufferedLogger();
    const mock = createMockLogger();
    buffered.attach(mock);

    buffered.debug('after-attach');
    expect(mock.calls).toEqual([{ level: 'debug', args: ['after-attach'] }]);
  });

  it('reports all levels as enabled while buffering', () => {
    const buffered = new BufferedLogger();
    expect(buffered.isLogLevelEnabled('trace')).toBe(true);
    expect(buffered.isLogLevelEnabled('fatal')).toBe(true);
  });

  it('delegates isLogLevelEnabled after attach', () => {
    const buffered = new BufferedLogger();
    const mock = createMockLogger();
    mock.isLogLevelEnabled = (level) => level === 'error';
    buffered.attach(mock);

    expect(buffered.isLogLevelEnabled('error')).toBe(true);
    expect(buffered.isLogLevelEnabled('trace')).toBe(false);
  });

  describe('flushToConsole', () => {
    it('writes entries buffered before any attach to the console', () => {
      const buffered = new BufferedLogger();
      buffered.info('why we are dying');
      buffered.fatal('the error');

      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      buffered.flushToConsole();

      expect(info.mock.calls).toEqual([['why we are dying']]);
      expect(error.mock.calls).toEqual([['the error']]);
    });

    it('keeps writing to the console afterwards', () => {
      // The caller's next act is typically to log *why* it is dying, so
      // re-buffering after the drain would lose exactly the message that
      // matters most.
      const buffered = new BufferedLogger();
      buffered.flushToConsole();

      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      buffered.fatal('logged after the drain');

      expect(error.mock.calls).toEqual([['logged after the drain']]);
    });

    it('is a no-op once a real logger is attached', () => {
      const buffered = new BufferedLogger();
      buffered.info('buffered');
      const mock = createMockLogger();
      buffered.attach(mock);

      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      buffered.flushToConsole();
      buffered.fatal('still goes to the logger');

      expect(info).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(mock.calls).toEqual([
        { level: 'info', args: ['buffered'] },
        { level: 'fatal', args: ['still goes to the logger'] },
      ]);
    });
  });

  it('clears buffer after attach', () => {
    const buffered = new BufferedLogger();
    buffered.info('buffered');

    const mock1 = createMockLogger();
    buffered.attach(mock1);
    expect(mock1.calls).toHaveLength(1);

    // Subsequent calls go directly to target
    const mock2 = createMockLogger();
    buffered.attach(mock2);
    expect(mock2.calls).toHaveLength(0);
  });
});
