import { execaCommand } from 'execa';
import type { Logger } from '@noemata/telemetry/logger';

export async function destroyContainers({
  logger,
  composeFile,
  cwd,
  env,
}: {
  logger: Logger;
  composeFile: string;
  cwd: string;
  env?: Record<string, string | undefined>;
}) {
  await execaCommand(
    `docker compose -p ${process.env.COMPOSE_PROJECT_NAME} -f ${composeFile} down --volumes --remove-orphans`,
    {
      cwd,
      env,
      stdio: 'inherit',
    },
  );
  logger.info('Destroyed containers');
}
