import { afterEach, describe, expect, test, vi } from 'vitest';
import { scheduleFrame } from './schedule_frame.ts';

describe('scheduleFrame', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('falls back to a timer when requestAnimationFrame never fires (paused tab)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', undefined);
    const cb = vi.fn();

    scheduleFrame(cb, 100);
    expect(cb).not.toHaveBeenCalled();

    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test('runs on the frame when it fires, and the fallback timer is cancelled', () => {
    vi.useFakeTimers();
    let frameCb: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frameCb = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const cb = vi.fn();

    scheduleFrame(cb, 100);
    frameCb!(0);
    expect(cb).toHaveBeenCalledTimes(1);

    // The racing timer must not fire a second time.
    vi.advanceTimersByTime(200);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test('cancel prevents the callback from running', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', undefined);
    const cb = vi.fn();

    const cancel = scheduleFrame(cb, 100);
    cancel();

    vi.advanceTimersByTime(200);
    expect(cb).not.toHaveBeenCalled();
  });
});
