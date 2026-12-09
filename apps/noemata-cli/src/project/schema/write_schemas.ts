import fsp from 'node:fs/promises';
import path from 'node:path';
import { ts, type JSONSchemaDocument } from '@noemata/tinyschema';
import {
  SCHEMA_DRAFT,
  serializeSchemaDocuments,
} from '@noemata/frames-schema/schema_document_set.ts';
import { projectConfigSchema } from '@noemata/project-config/project_config.ts';
import { projectLocalConfigSchema } from '@noemata/project-config/local/project_local_config.ts';
import { EMPTY_SETTINGS_SCHEMA, type SettingsOwner } from '../../integrations/settings.ts';
import { toPosix } from '../../init/pack_io.ts';
import type { ProjectPaths } from '../project_paths.ts';

/**
 * Generate the project-local JSON Schemas for `noemata.json`,
 * `noemata.local.json`, `*.frame.json`, `*.page.json` and the `.overrides`
 * overlays into `.data/schemas/`
 * (gitignored, regenerated), serializing the same in-bundle tinyschema documents
 * `gen:schema` commits to `packages/docs/schema/`. Runtime generation keeps the
 * schemas locked to the installed CLI version — no bundled copy to ship or let
 * drift.
 *
 * Each document is written to its own `$id` so the cross-document `$ref`s
 * between them resolve against sibling files; editors follow those from disk
 * with no fetch. Written minified — nothing reads these in a diff, and it
 * halves the bytes.
 *
 * The schemas of `noemata.json` and `noemata.local.json` are the exceptions:
 * {@link projectConfigSchema} and {@link projectLocalConfigSchema} are not
 * owned by a document and share no definitions with the frame vocabulary, so
 * each stays self-contained.
 *
 * Each file is written only when its content changed, so an idempotent
 * `noemata compose up` doesn't churn mtimes or trip the workspace file watcher.
 */
export async function writeProjectSchemas(
  paths: ProjectPaths,
  integrations: readonly SettingsOwner[],
): Promise<void> {
  const documents = [
    {
      file: paths.schemas.projectSchema,
      schema: withInstalledIntegrationSchemas(
        ts.standalone(projectConfigSchema, { draft: SCHEMA_DRAFT }),
        integrations,
      ),
    },
    {
      file: paths.schemas.projectLocalSchema,
      schema: ts.standalone(projectLocalConfigSchema, { draft: SCHEMA_DRAFT }),
    },
    ...serializeSchemaDocuments().map(({ fileName, schema }) => ({
      file: path.join(paths.schemas.dir, fileName),
      schema,
    })),
  ];

  await fsp.mkdir(paths.schemas.dir, { recursive: true });
  await Promise.all(
    documents.map(({ file, schema }) => writeIfChanged(file, `${JSON.stringify(schema)}\n`)),
  );
}

const INSTALLED_DEFINITION = 'ProjectInstalledIntegrationsConfig';

function isObjectSchema(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Put each integration's settings schema under its id in the serialized
 * `installed` definition, so editors complete and validate per-integration
 * settings. The definition keeps accepting any other id, since a package
 * that failed to load is not in the list.
 */
export function withInstalledIntegrationSchemas(
  document: JSONSchemaDocument,
  integrations: readonly SettingsOwner[],
): JSONSchemaDocument {
  const installed = document.$defs[INSTALLED_DEFINITION];
  if (!isObjectSchema(installed)) {
    throw new Error(`project schema has no ${INSTALLED_DEFINITION} definition`);
  }
  const properties = Object.fromEntries(
    integrations.map((integration) => {
      // `$schema` is a document-level keyword; the file's copy must not travel
      // into the embedded subschema.
      const { $schema: _omit, ...schema } = integration.settingsSchema ?? EMPTY_SETTINGS_SCHEMA;
      return [integration.id, schema];
    }),
  );
  return {
    ...document,
    $defs: { ...document.$defs, [INSTALLED_DEFINITION]: { ...installed, properties } },
  };
}

/** Write `content` to `file` only when it differs from what's on disk. */
async function writeIfChanged(file: string, content: string): Promise<void> {
  const existing = await fsp.readFile(file, 'utf-8').catch(() => null);
  if (existing === content) {
    return;
  }
  await fsp.writeFile(file, content, 'utf-8');
}

/**
 * The `$schema` reference to embed in a file at {@link fileDir} that points at
 * the schema written to {@link schemaFile}. Returns a posix relative path
 * prefixed with `./` for same-or-downward targets so it reads unambiguously and
 * resolves the same on every platform (editors resolve `$schema` relative to
 * the referencing file).
 */
export function schemaRef(fileDir: string, schemaFile: string): string {
  const rel = toPosix(path.relative(fileDir, schemaFile));
  // Leave already-explicit upward paths (`../…`) alone; prefix everything else
  // with `./`. Test `startsWith('..')`, not `'.'`, so a downward dotdir target
  // (e.g. `.data/schemas/…`) still gets the `./` prefix.
  return rel.startsWith('..') ? rel : `./${rel}`;
}
