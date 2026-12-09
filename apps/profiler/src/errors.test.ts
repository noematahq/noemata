import { describe, expect, it } from 'vitest';
import {
  CancelledError,
  InspectorAttachError,
  InspectorBusyError,
  InspectorConflictError,
  InvalidProfileOptionsError,
  ProcessNotFoundError,
  SpawnFailedError,
  UnsupportedPlatformError,
} from './errors.ts';

describe('error classes', () => {
  it('InspectorAttachError carries the port and preserves the cause', () => {
    const cause = new Error('ECONNREFUSED');
    const err = new InspectorAttachError(9229, { cause });
    expect(err.name).toBe('InspectorAttachError');
    expect(err.port).toBe(9229);
    expect(err.cause).toBe(cause);
    expect(InspectorAttachError.is(err)).toBe(true);
    expect(InspectorAttachError.is(new Error('other'))).toBe(false);
  });

  it('InspectorBusyError carries the port and a helpful message', () => {
    const err = new InspectorBusyError(9230);
    expect(err.port).toBe(9230);
    expect(err.message).toContain('9230');
    expect(InspectorBusyError.is(err)).toBe(true);
  });

  it('InspectorConflictError carries port, expected pid, and actual pid', () => {
    const err = new InspectorConflictError(9229, 100, 200);
    expect(err.port).toBe(9229);
    expect(err.expectedPid).toBe(100);
    expect(err.actualPid).toBe(200);
    expect(err.message).toContain('200');
    expect(err.message).toContain('100');
    expect(InspectorConflictError.is(err)).toBe(true);
  });

  it('ProcessNotFoundError, SpawnFailedError, UnsupportedPlatformError, CancelledError, InvalidProfileOptionsError all have type guards that reject non-matches', () => {
    const a = new ProcessNotFoundError('not found');
    const b = new SpawnFailedError('spawn failed');
    const c = new UnsupportedPlatformError('win32', 'auto-open');
    const d = new CancelledError();
    const e = new InvalidProfileOptionsError('bad opts');

    expect(ProcessNotFoundError.is(a)).toBe(true);
    expect(ProcessNotFoundError.is(b)).toBe(false);
    expect(SpawnFailedError.is(b)).toBe(true);
    expect(UnsupportedPlatformError.is(c)).toBe(true);
    expect(c.platform).toBe('win32');
    expect(CancelledError.is(d)).toBe(true);
    expect(InvalidProfileOptionsError.is(e)).toBe(true);
  });

  it('every custom error extends Error so `instanceof Error` still works', () => {
    expect(new InspectorConflictError(9229, 1, 2)).toBeInstanceOf(Error);
    expect(new CancelledError()).toBeInstanceOf(Error);
    expect(new InvalidProfileOptionsError('x')).toBeInstanceOf(Error);
  });
});
