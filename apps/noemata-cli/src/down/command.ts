import { runCLICommand } from '../run_cli_command.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { stopAllForProject } from '../services/process/running.ts';
import { stopProjectAgentTurns } from '../services/process/stop_project_agent_turns.ts';

export async function runDown(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });

      await stopAllForProject(project);
      await stopProjectAgentTurns(project.dir);
    },
    {
      usage: 'noemata compose stop [--project <path>]',
      description:
        'Stops all project services, including supervisors started under older configs. Stops running agent turns ' +
        'and clears queued prompts. Use `noemata compose kill` to find stray processes across worktrees.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
      },
    },
  );
}
