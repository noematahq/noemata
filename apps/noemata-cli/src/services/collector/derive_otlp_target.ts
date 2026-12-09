import { resolveServicePort } from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { OTLPTarget } from '@noemata/telemetry';
import {
  DEFAULT_COLLECTOR_HTTP_PORT,
  type ProjectCollectorConfig,
} from '@noemata/project-config/collect/collect_config.ts';

/**
 * OTLP-HTTP endpoint that integration sources (Claude Code, etc.)
 * should be pointed at:
 *
 * - `binary` / `docker`: the managed collector on
 *   `http://127.0.0.1:<httpPort>`.
 * - `external`: the user-provided `hosts` URL verbatim — this is the
 *   escape hatch for "I have a collector somewhere else, just wire
 *   my sources to it".
 *
 * The protocol is always `http/protobuf` since that's the only one
 * the managed collector exposes via the OTLP receiver's `http`
 * protocol block (port 4318), and the OTLP HTTP receiver speaks
 * protobuf by default.
 *
 * `portOffset` is the worktree port offset of the project, which the managed
 * collector adds to an `'auto'` port.
 */
export function deriveOTLPTarget(
  collector: ProjectCollectorConfig,
  portOffset: number,
): OTLPTarget {
  const variant = fromExternalVariant(collector);
  switch (variant.type) {
    case 'binary':
      return {
        endpoint: `http://127.0.0.1:${resolveServicePort(variant.value.http_port, DEFAULT_COLLECTOR_HTTP_PORT, portOffset)}`,
        protocol: 'http/protobuf',
      };
    case 'external':
      return {
        endpoint: variant.value.hosts ?? `http://127.0.0.1:${DEFAULT_COLLECTOR_HTTP_PORT}`,
        protocol: 'http/protobuf',
      };
  }
}
