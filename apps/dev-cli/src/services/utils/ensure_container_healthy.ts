import { execaCommand } from 'execa';
import { ensureContainerStarted } from './ensure_container_started.ts';

export async function ensureContainerHealthy({
  composeFile,
  service,
  container,
  cwd,
  env,
  timeoutMs = 60000,
  pollIntervalMs = 1000,
}: {
  composeFile: string;
  /** The docker-compose service name */
  service: string;
  /** The container name (for docker inspect). Defaults to service name. */
  container?: string;
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  pollIntervalMs?: number;
}) {
  const containerName = container ?? service;

  await ensureContainerStarted({ composeFile, service, cwd, env });

  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const { stdout } = await execaCommand(
      `docker inspect --format='{{.State.Health.Status}}' ${containerName}`,
      { cwd, env },
    ).catch(() => {
      return {
        stdout: '',
      };
    });

    const status = stdout?.trim();

    if (status?.includes('healthy')) {
      return;
    }

    if (status?.includes('unhealthy')) {
      throw new Error(`Container ${containerName} is unhealthy`);
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error(
    `Timed out waiting for container ${containerName} to become healthy after ${timeoutMs}ms`,
  );
}
