// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { defer } from '@noemata/std/defer.ts';
import { useLoaded } from './use_loaded.ts';

describe('useLoaded', () => {
  it('returns the loading state, then the loaded value', async () => {
    const value = defer<string>();
    const load = () => value.asPromise();
    const { result } = renderHook(() => useLoaded(load));

    expect(result.current).toEqual({ loading: {} });
    await act(async () => value.resolve('text'));

    expect(result.current).toEqual({ loaded: 'text' });
  });

  it('returns the message of a failed load', async () => {
    const load = async (): Promise<string> => {
      throw new Error('not found');
    };
    const { result } = renderHook(() => useLoaded(load));
    await act(async () => {});

    expect(result.current).toEqual({ failed: { message: 'not found' } });
  });

  it('aborts the earlier load and ignores its result when `load` changes', async () => {
    const first = defer<string>();
    const signals: AbortSignal[] = [];
    const loadFirst = (signal: AbortSignal) => {
      signals.push(signal);
      return first.asPromise();
    };
    const loadSecond = async () => 'second';
    const { result, rerender } = renderHook(({ load }) => useLoaded(load), {
      initialProps: { load: loadFirst as (signal: AbortSignal) => Promise<string> },
    });

    rerender({ load: loadSecond });
    await act(async () => first.resolve('first'));

    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(result.current).toEqual({ loaded: 'second' });
  });
});
