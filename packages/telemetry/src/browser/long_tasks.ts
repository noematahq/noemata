import { getMeter } from '../shared/metrics/get_meter.ts';
import {
  METER_SCOPE_BROWSER,
  METRIC_BROWSER_LONG_TASK_DURATION,
  METRIC_BROWSER_TOTAL_BLOCKING_TIME,
} from '../shared/metrics/metric_names.ts';
import { ATTR_HTTP_ROUTE } from '../shared/semconv.ts';

/**
 * The long-task threshold defined by the spec: tasks exceeding 50 ms block
 * the main thread. Total blocking time is the sum of (duration − 50) across
 * all long tasks in a navigation.
 */
const LONG_TASK_THRESHOLD_MS = 50;

/**
 * Observe long tasks via `PerformanceObserver` and record:
 *
 * - `noemata.browser.long_task.duration` histogram per task (with route)
 * - `noemata.browser.total_blocking_time` histogram flushed once per
 *   navigation on page hide (same timing as web vitals)
 *
 * Returns a teardown that removes the listener and disconnects the observer.
 */
export function registerLongTaskObserver(
  routeProvider: () => string | undefined,
  onFlush?: () => void,
): () => void {
  if (typeof PerformanceObserver === 'undefined') {
    return () => {};
  }

  const meter = getMeter(METER_SCOPE_BROWSER);
  const longTaskDuration = meter.histogram(METRIC_BROWSER_LONG_TASK_DURATION, {
    description: 'Browser long task duration',
    unit: 'ms',
  });
  const tbtHistogram = meter.histogram(METRIC_BROWSER_TOTAL_BLOCKING_TIME, {
    description: 'Total blocking time per navigation',
    unit: 'ms',
  });

  let totalBlockingTime = 0;

  let observer: PerformanceObserver;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const route = routeProvider();
        const attrs = route !== undefined ? { [ATTR_HTTP_ROUTE]: route } : {};
        longTaskDuration.record(entry.duration, attrs);
        if (entry.duration > LONG_TASK_THRESHOLD_MS) {
          totalBlockingTime += entry.duration - LONG_TASK_THRESHOLD_MS;
        }
      }
    });
    observer.observe({ type: 'longtask', buffered: true });
  } catch {
    return () => {};
  }

  let flushed = false;
  const onHidden = (): void => {
    if (flushed || document.visibilityState !== 'hidden') {
      return;
    }
    flushed = true;
    if (totalBlockingTime > 0) {
      tbtHistogram.record(totalBlockingTime);
    }
    onFlush?.();
    observer.disconnect();
  };
  document.addEventListener('visibilitychange', onHidden);

  return () => {
    document.removeEventListener('visibilitychange', onHidden);
    observer.disconnect();
  };
}
