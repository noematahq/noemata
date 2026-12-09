import { run } from '@noemata/app-bootstrap/run.ts';
import { assertDevLaunchAvailable } from '../noemata/start.ts';
import { SERVICE_KINDS, type ServiceKind } from '../service_kind.ts';
import { CLI_SERVICE_NAME } from '../../run_cli_command.ts';
import { runSupervisor } from './supervisor.ts';

export async function runSuperviseCommand(): Promise<void> {
  await run(
    async ({ args }) => {
      const raw = args.positionals[0];
      if (!raw || !isServiceKind(raw)) {
        throw new Error(`Usage: noemata __supervise <${SERVICE_KINDS.join('|')}> --project <dir>`);
      }
      const projectDir = args.values.project;
      if (!projectDir) {
        throw new Error('--project is required');
      }

      // `up` only forwards `--dev` when it resolved dev mode itself, but this
      // is a separate entry point: check before the supervisor starts writing
      // PID files rather than when the service start is built.
      const dev = Boolean(args.values.dev);
      assertDevLaunchAvailable(dev);

      await runSupervisor({ service: raw, projectDir, dev });
    },
    {
      telemetry: { serviceName: CLI_SERVICE_NAME, trace: 'new' },
      allowPositionals: true,
      options: {
        project: { type: 'string', short: 'p' },
        dev: { type: 'boolean', default: false },
      },
    },
  );
}

function isServiceKind(value: string): value is ServiceKind {
  return (SERVICE_KINDS as readonly string[]).includes(value);
}
