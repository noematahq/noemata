import type { BrowserTelemetryHandle } from '@noemata/telemetry/browser';
import {
  RENDER_FLUSH_TELEMETRY_PROPERTY,
  RENDER_RUN_ID_PROPERTY,
} from '../../shared/render/render_state.ts';

const globals = globalThis as typeof globalThis & Record<string, unknown>;

/**
 * The run id `noemata screenshot` installed on the page, or `undefined` on a
 * page no CLI run drives. Read on every call because a reused browser document
 * is captured again under a new run.
 */
export function readInjectedRunId(): string | undefined {
  const value = globals[RENDER_RUN_ID_PROPERTY];
  return typeof value === 'string' ? value : undefined;
}

/** Expose the telemetry flush to the CLI driver, on a page a CLI run loaded. */
export function installTelemetryFlush(telemetry: BrowserTelemetryHandle): void {
  if (readInjectedRunId() !== undefined) {
    const flush = () => telemetry.forceFlush();
    globals[RENDER_FLUSH_TELEMETRY_PROPERTY] = flush;
  }
}
