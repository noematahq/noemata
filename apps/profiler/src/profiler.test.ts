import { describe, expect, it } from 'vitest';
import { InvalidProfileOptionsError } from './errors.ts';
import { validateOptions } from './profiler.ts';
import type { ProfileOptions } from './types.ts';

function opts(
  overrides: Partial<ProfileOptions> & { target: ProfileOptions['target'] },
): ProfileOptions {
  return { kind: { type: 'cpu' }, ...overrides };
}

describe('validateOptions', () => {
  it('accepts a well-formed spawn target', () => {
    expect(() =>
      validateOptions(opts({ target: { type: 'spawn', command: ['node', 'x.js'] } }), 9229),
    ).not.toThrow();
  });

  it('rejects spawn + heap snapshot (races the child exit)', () => {
    expect(() =>
      validateOptions(
        opts({
          target: { type: 'spawn', command: ['node', 'x.js'] },
          kind: { type: 'heap', mode: 'snapshot' },
        }),
        9229,
      ),
    ).toThrow(InvalidProfileOptionsError);
  });

  it('rejects empty spawn command', () => {
    expect(() => validateOptions(opts({ target: { type: 'spawn', command: [] } }), 9229)).toThrow(
      /command is empty/,
    );
  });

  it('rejects pid <= 0', () => {
    for (const pid of [0, -1, -100]) {
      expect(() => validateOptions(opts({ target: { type: 'pid', pid } }), 9229)).toThrow(
        InvalidProfileOptionsError,
      );
    }
  });

  it('rejects non-integer pid (NaN, float)', () => {
    expect(() => validateOptions(opts({ target: { type: 'pid', pid: Number.NaN } }), 9229)).toThrow(
      InvalidProfileOptionsError,
    );
    expect(() => validateOptions(opts({ target: { type: 'pid', pid: 1.5 } }), 9229)).toThrow(
      InvalidProfileOptionsError,
    );
  });

  it('accepts a valid pid target on the default inspector port', () => {
    expect(() => validateOptions(opts({ target: { type: 'pid', pid: 1234 } }), 9229)).not.toThrow();
  });

  it('rejects pid target with --inspector-port != 9229 (SIGUSR1 only ever opens default)', () => {
    expect(() => validateOptions(opts({ target: { type: 'pid', pid: 1234 } }), 9230)).toThrow(
      /SIGUSR1/,
    );
  });

  it('rejects port <= 0 and non-integer ports', () => {
    for (const port of [0, -1, Number.NaN, 1.5]) {
      expect(() => validateOptions(opts({ target: { type: 'port', port } }), 9229)).toThrow(
        InvalidProfileOptionsError,
      );
    }
  });

  it('rejects port target with --inspector-port != 9229', () => {
    expect(() => validateOptions(opts({ target: { type: 'port', port: 5173 } }), 9230)).toThrow(
      /SIGUSR1/,
    );
  });
});
