import { TelemetryCapture } from '../../shared/capture/telemetry_capture.ts';

let capture: TelemetryCapture | undefined;

/**
 * The page-wide capture singleton. Lazily created so surfaces that read
 * it (or tests/Storybook without `initBrowserTelemetry`) always get a
 * functional, possibly-empty buffer. Server-side runs attach their own
 * short-lived instances instead (`registerTelemetryCapture`).
 */
export function getTelemetryCapture(): TelemetryCapture {
  return (capture ??= new TelemetryCapture());
}
