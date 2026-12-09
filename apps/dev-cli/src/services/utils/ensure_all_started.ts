import { execaCommand } from 'execa';

export async function ensureAllStarted({
  composeFile,
  cwd,
  env,
}: {
  composeFile: string;
  cwd: string;
  env?: Record<string, string | undefined>;
}) {
  await execaCommand(
    `docker compose -p ${process.env.COMPOSE_PROJECT_NAME} -f ${composeFile} up -d`,
    {
      cwd,
      stdio: 'inherit',
      env,
    },
  );
}
