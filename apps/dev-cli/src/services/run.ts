import { run } from '@noemata/app-bootstrap/run.ts';
import type { DBServiceGroup, DBServiceResources } from '@noemata/dev-cli/services/types.ts';
import { DEV_CLI_SERVICE_NAME } from '../dev_cli_telemetry.ts';

const COMMANDS = ['start', 'stop', 'destroy', 'restart'] as const;

export async function runServices({
  createServiceGroup,
}: {
  createServiceGroup: (resources: DBServiceResources) => DBServiceGroup;
}) {
  await run(
    async ({ args, logger }) => {
      const [command] = args.positionals as [(typeof COMMANDS)[number]];

      if (!COMMANDS.includes(command)) {
        throw new Error(`Command "${command}" should be one of ${COMMANDS.join(',')}`);
      }

      const resources: DBServiceResources = {
        logger,
      };

      const serviceGroup = createServiceGroup(resources);

      await serviceGroup[command]();
    },
    { telemetry: { serviceName: DEV_CLI_SERVICE_NAME, trace: 'new' }, allowPositionals: true },
  );
}
