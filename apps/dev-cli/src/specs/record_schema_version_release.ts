import fs from 'node:fs/promises';
import path from 'node:path';
import { format, resolveConfig } from 'prettier';
import { run } from '@noemata/app-bootstrap/run.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';
import { recordSchemaVersionRelease, type SchemaVersionFile } from './schema_version_sync.ts';
import { SCHEMA_VERSION_FILE } from './sync_schema_versions.ts';

const NOEMATA_MANIFEST = 'apps/noemata-cli/package.json';

/**
 * Records the Noemata version that `changeset version` assigned as the first
 * release of the current schema version. `pnpm version-packages` runs it.
 */
void run(
  async ({ logger }) => {
    const filePath = path.join(ROOT_DIR, SCHEMA_VERSION_FILE);
    const file: SchemaVersionFile = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const { version } = JSON.parse(
      await fs.readFile(path.join(ROOT_DIR, NOEMATA_MANIFEST), 'utf8'),
    );
    const next = recordSchemaVersionRelease(file, version);
    const changed = await writeFileIfChanged(
      filePath,
      await format(JSON.stringify(next, null, 2), {
        ...(await resolveConfig(filePath)),
        filepath: filePath,
      }),
    );
    logger.info(
      changed
        ? `Recorded noemata ${version} as the first release that serves schema version ${file.schema_version}.`
        : `A release already serves schema version ${file.schema_version}.`,
    );
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description: 'Record the current Noemata version as the first release of the schema version.',
  },
);
