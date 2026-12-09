import type { LocalServicePort } from './local_service_port.ts';
import { RuntimeConfigError } from './runtime_config_errors.ts';

export interface ProjectPortRequest {
  path: string;
  value: LocalServicePort | undefined;
  base: number;
  /** Inactive services keep concrete defaults without probing or reserving ports. */
  active: boolean;
}

/** Selects auto ports in ascending order, excluding all fixed ports and earlier selections. */
export async function resolveProjectPorts(
  requests: readonly ProjectPortRequest[],
  offset: number,
  isAvailable: (port: number, signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
): Promise<Map<string, number>> {
  signal.throwIfAborted();
  const selected = new Map<string, number>();
  const occupied = new Set<number>();
  for (const request of requests) {
    const value =
      typeof request.value === 'number'
        ? request.value
        : request.base + (request.value === 'worktree' ? offset : 0);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new RuntimeConfigError(request.path, 'Expected an integer from 1 to 65535.');
    }
    if (request.value === 'auto' && request.active) {
      continue;
    }
    if (request.active && occupied.has(value)) {
      throw new RuntimeConfigError(
        request.path,
        `Port ${value} is also assigned to another local service.`,
      );
    }
    selected.set(request.path, value);
    if (request.active) {
      occupied.add(value);
    }
  }
  // Each selection reserves a port for subsequent requests in this resolution.
  for (const request of requests) {
    if (selected.has(request.path)) {
      continue;
    }
    let candidate = request.base;
    while (candidate <= 65535) {
      signal.throwIfAborted();
      if (!occupied.has(candidate) && (await isAvailable(candidate, signal))) {
        break;
      }
      candidate++;
    }
    signal.throwIfAborted();
    if (candidate > 65535) {
      throw new RuntimeConfigError(
        request.path,
        'No available port at or above the standard port.',
      );
    }
    selected.set(request.path, candidate);
    occupied.add(candidate);
  }
  return selected;
}
