import { describe, expect, it } from 'vitest';
import { frameKeyOf, isPseudoFrame, parseFrameKey } from './frame_key.ts';
import type { V8CallFrame } from './v8_profile_types.ts';

function frame(overrides: Partial<V8CallFrame> = {}): V8CallFrame {
  return {
    functionName: 'doWork',
    scriptId: '1',
    url: 'file:///a.ts',
    lineNumber: 9,
    columnNumber: 0,
    ...overrides,
  };
}

describe('frame_key', () => {
  it('round-trips a normal frame', () => {
    const key = frameKeyOf(frame());
    expect(parseFrameKey(key)).toEqual({ function: 'doWork', file: 'file:///a.ts', line: 9 });
  });

  it('substitutes (anonymous) and <unknown> for empty fields', () => {
    expect(parseFrameKey(frameKeyOf(frame({ functionName: '', url: '' })))).toEqual({
      function: '(anonymous)',
      file: '<unknown>',
      line: 9,
    });
  });

  it('round-trips frames whose names contain JSON-significant characters', () => {
    const tricky = frame({
      functionName: 'with "quotes" and \\ backslashes\n\tand newlines',
      url: 'file:///a|b.ts',
    });
    expect(parseFrameKey(frameKeyOf(tricky))).toEqual({
      function: 'with "quotes" and \\ backslashes\n\tand newlines',
      file: 'file:///a|b.ts',
      line: 9,
    });
  });

  it('classifies V8 pseudo frames', () => {
    expect(isPseudoFrame(frame({ functionName: '(root)' }))).toBe(true);
    expect(isPseudoFrame(frame({ functionName: '(idle)' }))).toBe(true);
    expect(isPseudoFrame(frame({ functionName: '(program)' }))).toBe(true);
    expect(isPseudoFrame(frame({ functionName: '(garbage collector)' }))).toBe(true);
    expect(isPseudoFrame(frame({ functionName: 'doWork' }))).toBe(false);
    expect(isPseudoFrame(frame({ functionName: '' }))).toBe(false);
  });

  it('distinguishes frames that share a function name across files', () => {
    const a = frameKeyOf(frame({ functionName: 'render', url: 'file:///a.ts' }));
    const b = frameKeyOf(frame({ functionName: 'render', url: 'file:///b.ts' }));
    expect(a).not.toBe(b);
  });
});
