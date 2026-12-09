import fs from 'node:fs/promises';
import path from 'node:path';
import { format, resolveConfig } from 'prettier';
import { run } from '@noemata/app-bootstrap/run.ts';
import { withSDKPeerSourceRange } from '@noemata/dev-config/util/integration_ranges.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';

const SDK_MANIFEST = 'packages/integration-sdk/package.json';

/**
 * Sets the SDK peer range of each first-party integration package under
 * `packages/` to admit SDK versions below the next major. `pnpm
 * version-packages` runs this after `changeset version`, which writes an exact
 * peer range when the SDK receives a major release.
 */
void run(
  async ({ logger }) => {
    const readJSON = async (file: string): Promise<unknown> =>
      JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    const { version } = (await readJSON(path.join(ROOT_DIR, SDK_MANIFEST))) as { version: string };
    const packagesDir = path.join(ROOT_DIR, 'packages');
    const entries = await fs.readdir(packagesDir, { withFileTypes: true });
    const changed = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const filePath = path.join(packagesDir, entry.name, 'package.json');
          const manifest = await readJSON(filePath).catch(() => null);
          if (manifest === null) {
            return [];
          }
          const next = withSDKPeerSourceRange(manifest as object, version);
          if (next === manifest) {
            return [];
          }
          const written = await writeFileIfChanged(
            filePath,
            await format(JSON.stringify(next, null, 2), {
              ...(await resolveConfig(filePath)),
              filepath: filePath,
            }),
          );
          return written ? [path.relative(ROOT_DIR, filePath)] : [];
        }),
    );
    const files = changed.flat();
    logger.info(
      files.length > 0
        ? `Set the ${SDK_MANIFEST} peer range for ${version} in ${files.join(', ')}.`
        : 'The integration packages already declare the SDK peer range.',
    );
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description: 'Set the SDK peer range of the integration packages below the next SDK major.',
  },
);
