import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { frameStoreOver } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { ValidationDiagnostic } from '@noemata/frames/shared/store/validation_diagnostics.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { addSchemaKey } from './schema_key.ts';

const ADDS_SCHEMA_KEY = 'This file has no `$schema` key. Publishing adds it.';

/** A validation or test diagnostic from a planned publication. */
export interface PublicationIssue {
  /** The route, frame document id, or page id, or the workspace path of a templates, workflows, or overlay file. */
  target: string;
  /** The workspace path of the file that holds the finding. */
  path: string;
  /** The line and column of the finding in the validated contents of the file. */
  line: number;
  column: number;
  severity: 'warning' | 'error';
  message: string;
  pointer: string | null;
  /** The source lines around the finding, or `null` when none were extracted. */
  snippet: string | null;
  /** The rendered frame state, or null for a static diagnostic. */
  state: string | null;
}

export interface PublicationCheckReport {
  ok: boolean;
  issues: PublicationIssue[];
}

export interface ValidatePublicationOptions {
  /** The files of the planned revision. */
  directory: LayeredWorkingDirectory;
  /** The paths of the draft's local files, which the revision leaves out. */
  local: readonly string[];
  /** The resource checks of the host's database driver. */
  resources: ResourceChecks;
  /** Checks the credentials that the revision's secret declarations select. */
  credentials: CredentialClient | null;
  /** The workspace paths to validate, or `null` to validate every file. */
  only: ReadonlySet<string> | null;
  /**
   * The id of the layer of `directory` that holds the draft's changed files,
   * or `null` when no draft is layered. Validation warns for each of those
   * files that a publication adds a `$schema` key to.
   */
  draft: string | null;
  signal: AbortSignal;
}

/** Validates a planned revision and returns its checked store for subsequent tests. */
export async function validatePublication(
  options: ValidatePublicationOptions,
): Promise<{ store: FrameStore; report: PublicationCheckReport }> {
  options.signal.throwIfAborted();
  const store = frameStoreOver(options.directory, {
    dialect: options.resources.dialect,
    resources: options.resources,
    credentials: options.credentials,
    planner: null,
    // The revision has no local file, so a reference to one needs their paths to be reported.
    localPaths: options.local,
  });
  const [{ ok, diagnostics }, missingSchemaKeys] = await Promise.all([
    store.validateAll(options.only === null ? undefined : { only: options.only }),
    schemaKeyWarnings(options),
  ]);
  const issue =
    (severity: PublicationIssue['severity']) =>
    (diagnostic: ValidationDiagnostic): PublicationIssue => ({
      target: diagnostic.id,
      path: diagnostic.path,
      line: diagnostic.line,
      column: diagnostic.column,
      severity,
      message: diagnostic.message,
      pointer: diagnostic.pointer === '' ? null : diagnostic.pointer,
      snippet: diagnostic.snippet,
      state: null,
    });
  const issues: PublicationIssue[] = [
    ...diagnostics.warnings.map(issue('warning')),
    ...missingSchemaKeys,
    ...diagnostics.errors.map(issue('error')),
  ];
  return { store, report: { ok, issues } };
}

/** Warns for each validated draft file that publication will add a `$schema` key to. */
async function schemaKeyWarnings(options: ValidatePublicationOptions): Promise<PublicationIssue[]> {
  const { directory, draft, only, signal } = options;
  if (draft === null) {
    return [];
  }
  const entries = [...directory.tree.entries.values()].filter(
    (entry) => entry.layer === draft && (only === null || only.has(entry.path)),
  );
  const files = await directory.contents.read(entries, signal);
  return files
    .filter((file) => addSchemaKey(file) !== null)
    .map((file) => ({
      target: file.path,
      path: file.path,
      line: 1,
      column: 1,
      severity: 'warning',
      message: ADDS_SCHEMA_KEY,
      pointer: null,
      snippet: null,
      state: null,
    }));
}
