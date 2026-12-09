/**
 * Run `callback` on the next animation frame, falling back to a timer when
 * `requestAnimationFrame` doesn't actually fire.
 *
 * rAF is paused in hidden/background tabs (and some headless/embedded
 * environments), which would otherwise leave rAF-coalesced work — a crosshair
 * flush, a dimension commit — stuck indefinitely. This races rAF against a
 * `setTimeout`; whichever lands first runs the callback once and cancels the
 * other.
 *
 * In a healthy visible tab the frame (~16ms) always beats `fallbackMs`, so the
 * behaviour is identical to a plain `requestAnimationFrame`. Returns a function
 * that cancels the still-pending callback.
 */
export function scheduleFrame(callback: () => void, fallbackMs = 100): () => void {
  const handles: { frame?: number; timer?: ReturnType<typeof setTimeout> } = {};
  let settled = false;

  const cancel = () => {
    if (settled) {
      return;
    }
    settled = true;
    if (handles.frame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(handles.frame);
    }
    if (handles.timer !== undefined) {
      clearTimeout(handles.timer);
    }
  };

  const run = () => {
    if (settled) {
      return;
    }
    cancel();
    callback();
  };

  if (typeof requestAnimationFrame === 'function') {
    handles.frame = requestAnimationFrame(run);
  }
  handles.timer = setTimeout(run, fallbackMs);

  return cancel;
}
