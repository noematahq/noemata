import { useCallback, useContext, useEffect, useState } from 'react';
import { debounceTime } from 'rxjs';
import { getTelemetryCapture } from '@noemata/telemetry/browser';
import { buildFrameRunTelemetry } from '@noemata/frames/shared/debug/build_frame_run_telemetry.ts';
import type { FrameRunTelemetry } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  PRIMARY_RUNTIME_ID,
  RuntimeRegistryContext,
} from '../runtime_registry/runtime_registry_context.ts';
import { useCurrentFrame } from '../current_view/use_current_frame.ts';

const EMPTY: FrameRunTelemetry = { inspectables: [], loadStart: 0 };

export interface FrameRunTelemetryState {
  telemetry: FrameRunTelemetry;
  /**
   * Empty the capture buffer. The panel then shows the frame's inspectables
   * with no activity against them until new work runs.
   */
  clear(): void;
}

/**
 * Live debug telemetry for the primary runtime: the current snapshot's
 * inspectable tree joined with the in-memory span/log capture.
 *
 * Recomputes when the capture buffer changes (spans/logs land) and after
 * engine render cycles (snapshot structure changed), debounced a frame. The
 * engine handle is re-read from the {@link RuntimeRegistryContext} on every
 * recompute, so a runtime registered after this hook mounts is picked up by
 * the next capture notification.
 *
 * Every render of the frame accumulates, as in a browser's network panel. A
 * refresh or a filter change adds its queries beside the ones already there,
 * and {@link FrameRunTelemetryState.clear} is the only call that drops them.
 */
export function useFrameRunTelemetry(): FrameRunTelemetryState {
  const registry = useContext(RuntimeRegistryContext);
  const frame = useCurrentFrame();
  const frameId = frame?.frameId ?? null;
  const [telemetry, setTelemetry] = useState<FrameRunTelemetry>(EMPTY);
  // The page-wide singleton, so the same buffer the effect subscribes to is the
  // one `clear` empties.
  const capture = getTelemetryCapture();

  useEffect(() => {
    const recompute = () => {
      const engine = registry?.get(PRIMARY_RUNTIME_ID);
      if (!engine) {
        setTelemetry(EMPTY);
        return;
      }
      setTelemetry(
        buildFrameRunTelemetry({
          root: engine.buildSnapshot().root,
          readableNodeId: (nodeId) => engine.readableNodeId(nodeId),
          resolveSource: (nodeId) => engine.getNodeSourceLocation(nodeId),
          spans: capture.getSpans(),
          logs: capture.getLogs(),
          // Scope to the current frame: the capture is page-wide and still
          // holds a previously-viewed frame's spans after SPA navigation.
          ...(frameId !== null && { currentFrameId: frameId }),
        }),
      );
    };

    recompute();
    const unsubscribeCapture = capture.subscribe(recompute);
    const renderSubscription = registry
      ?.get(PRIMARY_RUNTIME_ID)
      ?.renderComplete$.pipe(debounceTime(16))
      .subscribe(recompute);

    return () => {
      unsubscribeCapture();
      renderSubscription?.unsubscribe();
    };
  }, [registry, frameId, capture]);

  const clear = useCallback(() => {
    capture.clear();
  }, [capture]);

  return { telemetry, clear };
}
