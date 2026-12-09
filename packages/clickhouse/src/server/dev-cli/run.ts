import { runServices } from '@noemata/dev-cli/services/run.ts';
import { ClickhouseServiceGroup } from './clickhouse_services.ts';

await runServices({
  createServiceGroup: (resources) => new ClickhouseServiceGroup(resources),
});
