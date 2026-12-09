import { execaCommand } from 'execa';

export async function ensureContainerStarted({
  composeFile,
  service,
  cwd,
  env,
}: {
  composeFile: string;
  /** The docker-compose service name */
  service: string;
  cwd: string;
  env?: Record<string, string | undefined>;
}) {
  await execaCommand(
    `docker compose -p ${process.env.COMPOSE_PROJECT_NAME} -f ${composeFile} up -d ${service}`,
    {
      cwd,
      stdio: 'inherit',
      env,
    },
  );
}
