import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { format, resolveConfig } from 'prettier';
import { run } from '@noemata/app-bootstrap/run.ts';
import { serializeSchemaDocuments } from '@noemata/frames-schema/schema_document_set.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { git, gitLine } from '../../checks/git_state.mts';
import { prePushBase } from '../../checks/pre_push_tree.mts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';
import { effectiveSchemaHash } from './effective_schema_hash.ts';
import {
  parseSnapshotModule,
  SNAPSHOT_INDEX_FILE,
  SNAPSHOTS_DIR,
  snapshotIndexModule,
  snapshotModule,
  snapshotModuleName,
  snapshotModuleVersion,
} from './schema_snapshot_module.ts';
import { noemataBump, type SchemaVersionFile, syncSchemaVersions } from './schema_version_sync.ts';

export const SCHEMA_VERSION_FILE =
  'packages/cwd/src/shared/deployment/deployment_schema_version.json';
const CHANGESET_DIR = '.changeset';
const CLI_MANIFEST_FILE = 'apps/noemata-cli/package.json';

/** The text of `file` at `base`, or `null` when it is missing or Git cannot read it. */
function readAtBase(base: string, file: string): string | null {
  try {
    return execFileSync('git', ['show', `${base}:${file}`], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      // Git reports a missing path or ref on stderr, and `null` already says so.
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function parseFile(text: string | null): SchemaVersionFile | null {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/** The snapshot versions in the working tree, with the effective hash of each. */
async function readSnapshots(): Promise<Map<number, string>> {
  const names = await fs.readdir(path.join(ROOT_DIR, SNAPSHOTS_DIR)).catch(() => []);
  const entries = await Promise.all(
    names.map(async (name) => {
      const version = snapshotModuleVersion(name);
      if (version === null) {
        return null;
      }
      const source = await fs.readFile(path.join(ROOT_DIR, SNAPSHOTS_DIR, name), 'utf8');
      return [version, effectiveSchemaHash(parseSnapshotModule(source))] as const;
    }),
  );
  return new Map(entries.filter((entry) => entry !== null));
}

/** The snapshot versions at `base`, with the effective hash of each. */
function readBaseSnapshots(base: string): Map<number, string> {
  const listed = git(['ls-tree', '--name-only', base, `${SNAPSHOTS_DIR}/`]) ?? '';
  return new Map(
    listed
      .split('\n')
      .filter((line) => line !== '')
      .flatMap((file) => {
        const version = snapshotModuleVersion(path.basename(file));
        const source = version === null ? null : readAtBase(base, file);
        return source === null
          ? []
          : [[version!, effectiveSchemaHash(parseSnapshotModule(source))]];
      }),
  );
}

/** The contents of the changesets that the working tree has and `base` does not. */
async function addedChangesets(base: string): Promise<string[]> {
  const mergeBase = gitLine(['merge-base', base, 'HEAD']);
  if (mergeBase === undefined) {
    return [];
  }
  const listed = [
    git(['diff', '--name-only', '--diff-filter=A', mergeBase, '--', CHANGESET_DIR]),
    git(['ls-files', '--others', '--exclude-standard', '--', CHANGESET_DIR]),
  ];
  const files = listed
    .flatMap((output) => output?.split('\n') ?? [])
    .filter((file) => file.endsWith('.md'));
  return Promise.all(files.map((file) => fs.readFile(path.join(ROOT_DIR, file), 'utf8')));
}

async function formatted(file: string, source: string): Promise<string> {
  const filePath = path.join(ROOT_DIR, file);
  return format(source, { ...(await resolveConfig(filePath)), filepath: filePath });
}

void run(
  async ({ args, logger }) => {
    const check = args.values.check;
    const base = prePushBase(process.env);
    const file = parseFile(await fs.readFile(path.join(ROOT_DIR, SCHEMA_VERSION_FILE), 'utf8'));
    if (file === null) {
      logger.error(`${SCHEMA_VERSION_FILE} is not valid JSON.`);
      throw new GracefulExitError(1);
    }
    const documents = serializeSchemaDocuments();
    const hash = effectiveSchemaHash(documents);
    const [snapshots, changesets, cliManifest] = await Promise.all([
      readSnapshots(),
      addedChangesets(base),
      fs.readFile(path.join(ROOT_DIR, CLI_MANIFEST_FILE), 'utf8'),
    ]);
    const sync = syncSchemaVersions({
      file,
      base: parseFile(readAtBase(base, SCHEMA_VERSION_FILE)),
      hash,
      snapshots,
      baseSnapshots: readBaseSnapshots(base),
      changesets: changesets.map(noemataBump).filter((bump) => bump !== null),
      noemataVersion: (JSON.parse(cliManifest) as { version: string }).version,
    });
    const problems = [...sync.problems];
    const versions = [
      ...new Set([...snapshots.keys(), ...(sync.write === null ? [] : [sync.write])]),
    ]
      .filter((version) => !sync.remove.includes(version))
      .sort((a, b) => a - b)
      .map(
        (version) => [version, version === sync.write ? hash : snapshots.get(version)!] as const,
      );
    const [index, written] = await Promise.all([
      formatted(SNAPSHOT_INDEX_FILE, snapshotIndexModule(versions)),
      fs.readFile(path.join(ROOT_DIR, SNAPSHOT_INDEX_FILE), 'utf8').catch(() => null),
    ]);
    const indexStale = written !== index;
    if (check) {
      if (sync.write !== null) {
        problems.push(`The snapshot of schema version ${sync.write} must be written.`);
      }
      for (const version of sync.remove) {
        problems.push(`The snapshot of schema version ${version} must be removed.`);
      }
      if (indexStale) {
        problems.push(`${SNAPSHOT_INDEX_FILE} is stale.`);
      }
      if (problems.length > 0) {
        problems.push('Run `pnpm all` and commit the result.');
      }
    }
    if (problems.length > 0) {
      for (const problem of problems) {
        logger.error(problem);
      }
      throw new GracefulExitError(1);
    }
    if (check) {
      logger.info(`Schema version ${file.schema_version} matches the authored-file schemas.`);
      return;
    }
    if (sync.write !== null) {
      const name = `${SNAPSHOTS_DIR}/${snapshotModuleName(sync.write)}`;
      await fs.mkdir(path.join(ROOT_DIR, SNAPSHOTS_DIR), { recursive: true });
      await writeFileIfChanged(
        path.join(ROOT_DIR, name),
        await formatted(name, snapshotModule(sync.write, documents)),
      );
      if (snapshots.has(sync.write)) {
        logger.info(
          `Rewrote the snapshot of schema version ${sync.write}, which no release serves yet: ${name}`,
        );
      } else {
        logger.info(`Wrote the snapshot of schema version ${sync.write}: ${name}`);
      }
    }
    for (const version of sync.remove) {
      const name = `${SNAPSHOTS_DIR}/${snapshotModuleName(version)}`;
      await fs.rm(path.join(ROOT_DIR, name));
      logger.info(`Removed the snapshot of schema version ${version}: ${name}`);
    }
    if (indexStale) {
      await fs.writeFile(path.join(ROOT_DIR, SNAPSHOT_INDEX_FILE), index);
      logger.info(`Wrote ${SNAPSHOT_INDEX_FILE}`);
    }
    logger.info(`Schema version ${file.schema_version} matches the authored-file schemas.`);
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description:
      'Keep the schema version snapshots in line with the authored-file schemas and the schema version file.',
    options: {
      check: {
        type: 'boolean',
        default: false,
        description: 'Report what is out of date without writing.',
      },
    },
  },
);
