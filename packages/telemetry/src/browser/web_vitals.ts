import { getMeter } from '../shared/metrics/get_meter.ts';
import {
  METER_SCOPE_BROWSER,
  METRIC_BROWSER_WEB_VITAL,
  METRIC_BROWSER_CLS,
} from '../shared/metrics/metric_names.ts';
import { ATTR_NOEMATA_WEB_VITAL } from '../shared/semconv.ts';

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

interface InteractionEntry extends PerformanceEntry {
  interactionId?: number;
}

/** Cap on tracked interactions — INP only needs the longest few. */
const MAX_TRACKED_INTERACTIONS = 50;

/**
 * Collect core web vitals via `PerformanceObserver` and record them as
 * OTel metrics. Dependency-free and defensive: any unsupported entry
 * type is skipped silently so this never throws into app bootstrap.
 *
 * - TTFB / FCP are recorded as soon as they are available.
 * - LCP, CLS and INP accumulate and are flushed once when the page is
 *   first hidden (the point at which they are considered final). The
 *   vitals are recorded before `onFlush` runs, so a metrics force-flush
 *   passed as `onFlush` exports them in the same turn. The observers are
 *   disconnected after that flush — there is nothing left to collect.
 *
 * Returns a teardown that removes the page-hide listener and disconnects
 * the observers (for symmetric shutdown / repeated init).
 */
export function registerWebVitals(onFlush?: () => void): () => void {
  if (typeof PerformanceObserver === 'undefined' || typeof performance === 'undefined') {
    return () => {};
  }

  const meter = getMeter(METER_SCOPE_BROWSER);
  const webVital = meter.histogram(METRIC_BROWSER_WEB_VITAL, {
    description: 'Browser web vital sample',
    unit: 'ms',
  });
  const clsHistogram = meter.histogram(METRIC_BROWSER_CLS, {
    description: 'Cumulative layout shift score',
    unit: '1',
  });

  const recordVital = (name: string, valueMs: number): void => {
    webVital.record(valueMs, { [ATTR_NOEMATA_WEB_VITAL]: name });
  };

  const observers: PerformanceObserver[] = [];

  recordTimeToFirstByte(recordVital);
  observe(observers, 'paint', (entries) => {
    for (const entry of entries) {
      if (entry.name === 'first-contentful-paint') {
        recordVital('fcp', entry.startTime);
      }
    }
  });

  let largestContentfulPaint = 0;
  observe(observers, 'largest-contentful-paint', (entries) => {
    const last = entries.at(-1);
    if (last) {
      largestContentfulPaint = last.startTime;
    }
  });

  let cumulativeLayoutShift = 0;
  observe(observers, 'layout-shift', (entries) => {
    for (const entry of entries as LayoutShiftEntry[]) {
      if (!entry.hadRecentInput) {
        cumulativeLayoutShift += entry.value;
      }
    }
  });

  // Interaction to Next Paint: the longest interaction latency, or a high
  // percentile once there are enough interactions (the web-vitals
  // estimate). Keyed by interactionId so a single interaction's many
  // event entries collapse to its worst frame; the map is bounded to the
  // longest {@link MAX_TRACKED_INTERACTIONS} so a long session can't grow
  // it without bound, while the true count drives the percentile index.
  let interactionCount = 0;
  const longestByInteraction = new Map<number, number>();
  observe(
    observers,
    'event',
    (entries) => {
      for (const entry of entries as InteractionEntry[]) {
        if (entry.interactionId && entry.interactionId > 0) {
          trackInteraction(longestByInteraction, entry.interactionId, entry.duration, () => {
            interactionCount += 1;
          });
        }
      }
    },
    { durationThreshold: 40 },
  );

  const disconnectAll = (): void => {
    for (const observer of observers) {
      observer.disconnect();
    }
  };

  const removeListener = flushOncePageHidden(() => {
    if (largestContentfulPaint > 0) {
      recordVital('lcp', largestContentfulPaint);
    }
    clsHistogram.record(cumulativeLayoutShift);
    const inp = interactionToNextPaint(longestByInteraction, interactionCount);
    if (inp !== undefined) {
      recordVital('inp', inp);
    }
    // Flush AFTER the vitals are recorded, then stop collecting.
    onFlush?.();
    disconnectAll();
  });

  return () => {
    removeListener();
    disconnectAll();
  };
}

/**
 * Record an interaction's worst latency, keyed by id, bounding the map to
 * the longest {@link MAX_TRACKED_INTERACTIONS}. `onNew` fires when an id
 * is seen for the first time so callers can keep an unbounded total count.
 */
function trackInteraction(
  longest: Map<number, number>,
  interactionId: number,
  duration: number,
  onNew: () => void,
): void {
  if (!longest.has(interactionId)) {
    onNew();
  }
  longest.set(interactionId, Math.max(longest.get(interactionId) ?? 0, duration));
  if (longest.size <= MAX_TRACKED_INTERACTIONS) {
    return;
  }
  let smallestId: number | undefined;
  let smallest = Infinity;
  for (const [id, value] of longest) {
    if (value < smallest) {
      smallest = value;
      smallestId = id;
    }
  }
  if (smallestId !== undefined) {
    longest.delete(smallestId);
  }
}

/**
 * Estimate INP: the worst tracked interaction, or the ~98th percentile
 * (by total interaction count) once there are enough interactions.
 */
function interactionToNextPaint(
  longest: Map<number, number>,
  interactionCount: number,
): number | undefined {
  if (longest.size === 0) {
    return undefined;
  }
  const sorted = [...longest.values()].sort((a, b) => b - a);
  const index = Math.min(sorted.length - 1, Math.floor(interactionCount / 50));
  return sorted[index];
}

function recordTimeToFirstByte(record: (name: string, valueMs: number) => void): void {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (navigation && navigation.responseStart > 0) {
    record('ttfb', navigation.responseStart);
  }
}

function observe(
  observers: PerformanceObserver[],
  type: string,
  callback: (entries: PerformanceEntry[]) => void,
  options?: { durationThreshold?: number },
): void {
  try {
    const observer = new PerformanceObserver((list) => callback(list.getEntries()));
    observer.observe({ type, buffered: true, ...options });
    observers.push(observer);
  } catch {
    // Entry type unsupported in this browser — skip silently.
  }
}

function flushOncePageHidden(flush: () => void): () => void {
  let flushed = false;
  const onHidden = (): void => {
    if (flushed || document.visibilityState !== 'hidden') {
      return;
    }
    flushed = true;
    flush();
  };
  document.addEventListener('visibilitychange', onHidden);
  return () => document.removeEventListener('visibilitychange', onHidden);
}
