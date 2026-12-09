import { useCallback, useEffect, useRef, useState } from 'react';
import type { Span } from '@opentelemetry/api';
import {
  errorTypeOf,
  getMeter,
  startSpan,
  SpanStatusCode,
  truncate,
  METER_SCOPE_BROWSER,
  METRIC_FRAME_RENDER_DURATION,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_RENDER_ERROR,
  ATTR_NOEMATA_ROUTE,
  ATTR_NOEMATA_PAGE_ID,
  ATTR_NOEMATA_RENDER_INDEX,
  ATTR_NOEMATA_RENDER_SESSION_ID,
  ATTR_NOEMATA_SOURCE_PATH,
} from '@noemata/telemetry/semconv';
import type { RootFrame } from '../../shared/blocks/runtime/db_runtime_context.ts';
import type { Engine } from '../../shared/blocks/runtime/engine.ts';
import type { RuntimeError } from '../../shared/blocks/runtime/engine_errors.ts';
import type { Snapshot } from '../../shared/blocks/runtime/snapshot.ts';

const frameRenderDuration = getMeter(METER_SCOPE_BROWSER).histogram(METRIC_FRAME_RENDER_DURATION, {
  description: 'Frame render-to-settled duration',
  unit: 's',
});

/** Quiet period after a settled emission before the snapshot becomes stable. */
const STABLE_QUIET_MS = 100;

/** Maximum characters of a render error message recorded on the span. */
const MAX_RENDER_ERROR_MESSAGE = 300;

export interface EngineSnapshot {
  /** Latest snapshot emitted by the engine, or `null` before the first render. */
  snapshot: Snapshot | null;
  /**
   * True after a settled snapshot and {@link STABLE_QUIET_MS} of silence with
   * no render hold taken.
   */
  stable: boolean;
  /**
   * Takes a render hold, which keeps `stable` false while the DOM still
   * changes outside the engine (a code-split component loading, a lazy block
   * waiting for its first visibility check). Returns the release function.
   * Releasing the last hold starts a new quiet period.
   */
  holdStable: () => () => void;
}

/**
 * Returns the latest render snapshot and whether the render stream is stable.
 * Each render's `frame.render` span records `root`'s route and page id
 * beside `frameId`, as the render's statements do.
 */
export function useEngineSnapshot(
  engine: Engine,
  frameId: string | null,
  framePath?: string | null,
  root?: RootFrame | null,
): EngineSnapshot {
  // `renderComplete$` does not replay, so initialize from the current engine
  // snapshot to include a render that finished before this hook subscribed.
  const [state, setState] = useState(() => ({ engine, snapshot: renderedSnapshot(engine) }));
  if (state.engine !== engine) {
    setState({ engine, snapshot: renderedSnapshot(engine) });
  }
  const snapshot = state.engine === engine ? state.snapshot : renderedSnapshot(engine);
  const [stable, setStable] = useState(false);
  // Holds survive an engine change and can be taken before this hook's effect
  // runs, so the count is a ref.
  const holds = useRef(0);
  const restartQuietPeriod = useRef<() => void>(() => {});
  const routeId = root?.route?.routeId;
  const pageId = root?.pageId ?? undefined;

  useEffect(() => {
    // One open `frame.render` span at a time — the render currently in flight.
    let renderSpan: Span | undefined;
    let openIndex: number | undefined;
    let startedAt = 0;

    // Open a span when a new render becomes visible while unsettled, and close
    // it once the engine settles. The render is engine-owned (a query opens it
    // via `beginRenderSession`), so a re-query gets its own span without the
    // render span having to be an ambient parent.
    const syncRenderSpan = (snap: Snapshot): void => {
      const settled = snap.settled && snap.root !== null;
      const render = engine.getRenderSession();
      if (render && render.index !== openIndex && !settled) {
        if (renderSpan) {
          renderSpan.end(); // previous render never observed settling — close it
        }
        renderSpan = startSpan('frame.render', {
          scope: METER_SCOPE_BROWSER,
          attributes: {
            ...(frameId !== null && { [ATTR_NOEMATA_FRAME_ID]: frameId }),
            ...(routeId !== undefined && { [ATTR_NOEMATA_ROUTE]: routeId }),
            ...(pageId !== undefined && { [ATTR_NOEMATA_PAGE_ID]: pageId }),
            ...(framePath && { [ATTR_NOEMATA_SOURCE_PATH]: framePath }),
            [ATTR_NOEMATA_RENDER_SESSION_ID]: render.sessionId,
            [ATTR_NOEMATA_RENDER_INDEX]: render.index,
          },
        });
        openIndex = render.index;
        startedAt = performance.now();
      }
      if (settled && renderSpan) {
        if (snap.errorCount > 0) {
          renderSpan.setAttribute(ATTR_NOEMATA_RENDER_ERROR, true);
          recordRenderFailure(renderSpan, engine.firstError());
        } else {
          renderSpan.setStatus({ code: SpanStatusCode.OK });
        }
        renderSpan.end();
        renderSpan = undefined;
        // Keep the frame-render-duration metric to the initial render so its
        // meaning (time to first paint of data) is unchanged; re-render spans
        // still carry their own duration.
        if (openIndex === 0) {
          frameRenderDuration.record((performance.now() - startedAt) / 1000);
        }
      }
    };

    // Every emission and every hold change resets the timer, because a
    // settled render can trigger another render after React commits the
    // resulting DOM.
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const restart = (): void => {
      clearTimeout(quietTimer);
      setStable(false);
      if (settled && holds.current === 0) {
        quietTimer = setTimeout(() => setStable(true), STABLE_QUIET_MS);
      }
    };
    restartQuietPeriod.current = restart;
    const trackStability = (snap: Snapshot): void => {
      settled = snap.settled;
      restart();
    };

    // Start the quiet period if the engine already has a settled render.
    const current = engine.buildSnapshot();
    syncRenderSpan(current);
    settled = current.root !== null && current.settled;
    restart();

    const subscription = engine.renderComplete$.subscribe(() => {
      const next = engine.buildSnapshot();
      setState({ engine, snapshot: next });
      syncRenderSpan(next);
      trackStability(next);
    });
    return () => {
      subscription.unsubscribe();
      clearTimeout(quietTimer);
      const noRestart = () => {};
      restartQuietPeriod.current = noRestart;
      if (renderSpan) {
        // Unmounted mid-session — close the span without recording a
        // (misleading) duration.
        renderSpan.end();
      }
    };
  }, [engine, frameId, framePath, routeId, pageId]);

  const holdStable = useCallback(() => {
    holds.current += 1;
    restartQuietPeriod.current();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      holds.current -= 1;
      restartQuietPeriod.current();
    };
  }, []);

  return { snapshot, stable, holdStable };
}

/** The engine's current snapshot once it has a rendered root, else `null`. */
function renderedSnapshot(engine: Engine): Snapshot | null {
  const snapshot = engine.buildSnapshot();
  return snapshot.root === null ? null : snapshot;
}

/** Records the first render error on the span, when available. */
function recordRenderFailure(span: Span, error: RuntimeError | undefined): void {
  if (error === undefined) {
    span.setStatus({ code: SpanStatusCode.ERROR });
    return;
  }
  const message = truncate(error.summary, MAX_RENDER_ERROR_MESSAGE);
  span.recordException({ name: errorTypeOf(error.cause), message });
  span.setStatus({ code: SpanStatusCode.ERROR, message });
}
