import path from 'node:path';
import fs from 'node:fs/promises';
import { format, resolveConfig } from 'prettier';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { serializeSchemaDocuments } from '@noemata/frames-schema/schema_document_set.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';

void run(
  async ({ args, logger }) => {
    const dir = path.join(ROOT_DIR, 'packages', 'docs', 'schema');

    const config = await resolveConfig(path.join(dir, 'frame.json'));

    // These are committed and read in diffs, so they stay pretty-printed. The
    // project-local copies the CLI writes to `.data/schemas/` are machine-read
    // and minified instead — same content, half the bytes.
    const results = await Promise.all(
      serializeSchemaDocuments().map(async ({ fileName, schema }) => {
        const filePath = path.join(dir, fileName);
        const relPath = path.relative(ROOT_DIR, filePath);
        // Format through Prettier with the repo's config so the generated file
        // is byte-identical to what the prettier check expects. Pretty-print
        // first: Prettier's default `objectWrap: preserve` keys object
        // expansion off the input, so the indented form yields the same result
        // as `prettier --write`.
        const formatted = await format(JSON.stringify(schema, null, 2), {
          ...config,
          filepath: filePath,
        });
        return { fileName, filePath, relPath, formatted };
      }),
    );

    // Drift detection: generating proves the schemas build; comparing against
    // the committed files proves they are up to date. Never writes, so it is
    // safe to run in a read-only check pipeline.
    if (args.values.check) {
      const stale: string[] = [];
      await Promise.all(
        results.map(async ({ relPath, filePath, formatted }) => {
          const current = await fs.readFile(filePath, 'utf8').catch(() => null);
          if (current === formatted) {
            logger.info(`Schema up to date: ${relPath}`);
            return;
          }
          const reason = current === null ? 'file is missing' : 'on-disk content is stale';
          logger.error(`Schema drift detected in ${relPath} (${reason}).`);
          stale.push(relPath);
        }),
      );
      if (stale.length > 0) {
        logger.error('Run `pnpm gen:schema` and commit the result.');
        throw new GracefulExitError(1);
      }
      return;
    }

    await fs.mkdir(dir, { recursive: true });
    await Promise.all(
      results.map(async ({ relPath, filePath, formatted }) => {
        const changed = await writeFileIfChanged(filePath, formatted);
        logger.info(changed ? `Wrote schema: ${relPath}` : `Schema up to date: ${relPath}`);
      }),
    );
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description: 'Generate JSON schemas from specs.',
    options: {
      check: {
        type: 'boolean',
        default: false,
        description:
          'Verify the on-disk schemas match generated output (drift detection); do not write.',
      },
    },
  },
);
