import { execa } from 'execa';
import { DockerUnavailableError } from './demo_errors.ts';

/** Docker's total memory and the part running containers do not use, in bytes. */
export interface DockerMemory {
  readonly totalBytes: number;
  readonly freeBytes: number;
}

/**
 * Returns Docker's total memory (`docker info`) and the memory running
 * containers do not use (`docker stats`). Throws `DockerUnavailableError` when
 * Docker is unavailable.
 */
export async function dockerMemory(): Promise<DockerMemory> {
  let info: { MemTotal?: number; ServerErrors?: string[] };
  let stats: string;
  try {
    const [infoResult, statsResult] = await Promise.all([
      execa('docker', ['info', '--format', '{{json .}}']),
      execa('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}']),
    ]);
    info = JSON.parse(infoResult.stdout) as typeof info;
    stats = statsResult.stdout;
  } catch (error) {
    throw new DockerUnavailableError(error);
  }
  if (info.ServerErrors && info.ServerErrors.length > 0) {
    throw new DockerUnavailableError(new Error(info.ServerErrors.join('; ')));
  }
  const totalBytes = info.MemTotal ?? 0;
  const inUse = stats
    .split('\n')
    .filter(Boolean)
    .reduce((sum, line) => sum + parseMemoryUsage(line), 0);
  return { totalBytes, freeBytes: totalBytes - inUse };
}

const UNIT_BYTES: Record<string, number> = {
  B: 1,
  KIB: 1024,
  MIB: 1024 ** 2,
  GIB: 1024 ** 3,
  TIB: 1024 ** 4,
  KB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
  TB: 1000 ** 4,
};

/** Parses the usage half of a `docker stats` memory column, such as `125.4MiB / 7.654GiB`. */
export function parseMemoryUsage(column: string): number {
  const match = /^\s*([\d.]+)\s*([A-Za-z]+)/.exec(column);
  if (match === null) {
    return 0;
  }
  return Number(match[1]) * (UNIT_BYTES[match[2]!.toUpperCase()] ?? 0);
}
