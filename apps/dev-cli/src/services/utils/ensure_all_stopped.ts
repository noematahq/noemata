import { execaCommand } from 'execa';

export async function ensureAllStopped({
  composeFile,
  cwd,
  env,
}: {
  composeFile: string;
  cwd: string;
  env?: Record<string, string | undefined>;
}) {
  await execaCommand(
    `docker compose -p ${process.env.COMPOSE_PROJECT_NAME} -f ${composeFile} down`,
    {
      cwd,
      stdio: 'inherit',
      env,
    },
  );
}
