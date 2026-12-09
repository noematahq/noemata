import { parse, type ParseError } from 'jsonc-parser';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { textContents } from '@noemata/cwd/file_system';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { createValidatorFromJSONSchema } from '@noemata/tinyschema';
import type { SerializedSchemaDocument } from '@noemata/frames-schema/schema_document_set.ts';
import { decodeCompressedJSON } from '@noemata/std/server/compressed_json.ts';
import { SCHEMA_VERSION_SNAPSHOTS } from './schema_version_snapshots.ts';

type Validator = ReturnType<typeof createValidatorFromJSONSchema>;

/** The validator of each root document of a schema version, keyed by the file suffix it validates. */
type VersionValidators = ReadonlyMap<string, Validator>;

const validatorsByVersion = new Map<number, VersionValidators>();

/** Builds one validator per root document of `snapshot`, resolving references across its documents. */
function validatorsOf(snapshot: readonly SerializedSchemaDocument[]): VersionValidators {
  return new Map(
    snapshot
      .filter((document) => document.root)
      .map((document) => {
        const validator = createValidatorFromJSONSchema(document.schema);
        for (const other of snapshot) {
          if (other !== document) {
            validator.addSchema(other.schema);
          }
        }
        return [`.${document.fileName}`, validator];
      }),
  );
}

function versionValidators(version: number): VersionValidators {
  let validators = validatorsByVersion.get(version);
  if (validators === undefined) {
    validators = validatorsOf(decodeCompressedJSON(SCHEMA_VERSION_SNAPSHOTS.get(version)!));
    validatorsByVersion.set(version, validators);
  }
  return validators;
}

/** An authored file of the planned revision: its parsed value, or `invalid` when it is not valid JSON. */
type ParsedFile = { path: string } & ({ value: unknown } | { invalid: {} });

/** The parsed files of `directory` whose names end in one of `suffixes`. */
async function readAuthoredFiles(
  directory: LayeredWorkingDirectory,
  suffixes: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<ParsedFile[]> {
  const list = [...suffixes];
  const entries = [...directory.tree.entries.values()].filter((entry) =>
    list.some((suffix) => entry.path.endsWith(suffix)),
  );
  const files = await directory.contents.read(entries, signal);
  return files.map((file) => {
    const errors: ParseError[] = [];
    const value: unknown = parse(textContents(file.contents), errors, { allowTrailingComma: true });
    return errors.length === 0 ? { path: file.path, value } : { path: file.path, invalid: {} };
  });
}

/** Whether every file that one of `validators` applies to is accepted by it. */
function accepts(validators: VersionValidators, files: readonly ParsedFile[]): boolean {
  const entries = [...validators];
  return files.every((file) => {
    const validator = entries.find(([suffix]) => file.path.endsWith(suffix))?.[1];
    return validator === undefined || ('value' in file && validator.validate(file.value).valid);
  });
}

/**
 * Returns the lowest schema version, from `from` up to this build's newest,
 * whose authored-file schemas accept every authored file of `directory`. A
 * version is tried only when this build holds its schemas. Returns the
 * newest version when no older version accepts the files, including when a
 * file is not valid JSON.
 */
export async function lowestAcceptingSchemaVersion(options: {
  directory: LayeredWorkingDirectory;
  /** The lowest version to consider; see `lowestPublishableSchemaVersion`. */
  from: number;
  signal: AbortSignal;
}): Promise<number> {
  const { directory, from, signal } = options;
  const { newest } = SERVED_SCHEMA_VERSIONS;
  const candidates: number[] = [];
  for (let version = from; version < newest; version += 1) {
    if (SCHEMA_VERSION_SNAPSHOTS.has(version)) {
      candidates.push(version);
    }
  }
  if (candidates.length === 0) {
    return newest;
  }
  const suffixes = new Set(candidates.flatMap((version) => [...versionValidators(version).keys()]));
  const files = await readAuthoredFiles(directory, suffixes, signal);
  return candidates.find((version) => accepts(versionValidators(version), files)) ?? newest;
}
