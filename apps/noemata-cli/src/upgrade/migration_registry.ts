import type { File } from '@noemata/cwd/file_system';
import { UpgradeError } from './upgrade_errors.ts';
import { AuthoredFileError } from './helpers/authored_file_error.ts';
import { upgradeExpressionNames } from './migrations/0002_expression_names.ts';
import { upgradeExplicitEnabled } from './migrations/0003_explicit_enabled.ts';
import { upgradeRowTriggers, ROW_TRIGGERS_MIGRATION } from './migrations/0004_row_triggers.ts';
import {
  upgradeFrameVocabulary,
  FRAME_VOCABULARY_MIGRATION,
} from './migrations/0005_frame_vocabulary/files.ts';
import {
  upgradeDetectorRollups,
  DETECTOR_ROLLUPS_MIGRATION,
} from './migrations/0006_detector_rollups.ts';
import {
  upgradeTableColumnSubtitles,
  TABLE_COLUMN_SUBTITLES_MIGRATION,
} from './migrations/0007_table_column_subtitles.ts';
import {
  upgradeViewParameters,
  VIEW_PARAMETERS_MIGRATION,
} from './migrations/0008_view_parameters.ts';
import {
  upgradeExplicitImportTables,
  EXPLICIT_IMPORT_TABLES_MIGRATION,
} from './migrations/0010_explicit_import_tables.ts';
import {
  upgradeResourceOverrideBases,
  RESOURCE_OVERRIDE_BASES_MIGRATION,
} from './migrations/0011_resource_override_bases.ts';
import {
  upgradeResourceReferences,
  RESOURCE_REFERENCES_MIGRATION,
} from './migrations/0012_resource_references.ts';
import { upgradeCaseLookup, CASE_LOOKUP_MIGRATION } from './migrations/0013_case_lookup.ts';
import { upgradeBlockForeach, BLOCK_FOREACH_MIGRATION } from './migrations/0014_block_foreach.ts';
import {
  upgradeMetricLogCurrentDefault,
  METRIC_LOG_CURRENT_DEFAULT_MIGRATION,
} from './migrations/0015_metric_log_current_default.ts';

/**
 * An authored-file migration. A `file` script converts one file and keeps its
 * path. A `files` script converts the workspace file list and may add or remove
 * files.
 */
export type UpgradeScript =
  | { readonly id: string; readonly file: (file: File, schemaVersion: number) => File }
  | {
      readonly id: string;
      readonly files: (files: readonly File[], schemaVersion: number) => File[];
    };

/** Authored-file migrations in numeric order; IDs and implementations are immutable after release. */
export const UPGRADE_SCRIPTS: readonly UpgradeScript[] = [
  { id: '2026-10-26-expression-names', file: upgradeExpressionNames },
  { id: '2026-10-26-explicit-enabled', file: upgradeExplicitEnabled },
  { id: ROW_TRIGGERS_MIGRATION, file: upgradeRowTriggers },
  { id: FRAME_VOCABULARY_MIGRATION, file: upgradeFrameVocabulary },
  { id: DETECTOR_ROLLUPS_MIGRATION, file: upgradeDetectorRollups },
  { id: TABLE_COLUMN_SUBTITLES_MIGRATION, file: upgradeTableColumnSubtitles },
  { id: VIEW_PARAMETERS_MIGRATION, file: upgradeViewParameters },
  { id: EXPLICIT_IMPORT_TABLES_MIGRATION, file: upgradeExplicitImportTables },
  { id: RESOURCE_OVERRIDE_BASES_MIGRATION, files: upgradeResourceOverrideBases },
  { id: RESOURCE_REFERENCES_MIGRATION, file: upgradeResourceReferences },
  { id: CASE_LOOKUP_MIGRATION, file: upgradeCaseLookup },
  { id: BLOCK_FOREACH_MIGRATION, file: upgradeBlockForeach },
  { id: METRIC_LOG_CURRENT_DEFAULT_MIGRATION, file: upgradeMetricLogCurrentDefault },
];

/** The scripts that convert one file at a time. */
export const FILE_SCRIPTS: readonly UpgradeScript[] = UPGRADE_SCRIPTS.filter(
  (script) => 'file' in script,
);

/** The scripts that read the whole workspace. */
export const WORKSPACE_SCRIPTS: readonly UpgradeScript[] = UPGRADE_SCRIPTS.filter(
  (script) => 'files' in script,
);

/**
 * Applies scripts not listed in `completed`, in registry order, using
 * `schemaVersion`. A `file` script receives each file; a `files` script
 * receives the complete list. Every ID in `completed` must name a script in
 * this build.
 */
export function migrateFiles(
  files: readonly File[],
  completed: readonly string[],
  schemaVersion: number,
  scripts: readonly UpgradeScript[] = UPGRADE_SCRIPTS,
): File[] {
  const known: ReadonlySet<string> = new Set(UPGRADE_SCRIPTS.map(({ id }) => id));
  const unknown = completed.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new UpgradeError(
      `This build does not contain recorded migrations: ${unknown.join(', ')}. Use a newer build.`,
    );
  }
  const sources = new Map(files.map((file) => [file.path, file]));
  let result = [...files];
  for (const script of scripts) {
    if (completed.includes(script.id)) {
      continue;
    }
    try {
      result =
        'file' in script
          ? result.map((file) => script.file(file, schemaVersion))
          : script.files(result, schemaVersion);
    } catch (error) {
      if (AuthoredFileError.is(error)) {
        // Earlier scripts can change a file's text; the location is resolved against the input.
        throw error.atSource(sources.get(error.file.path) ?? error.file);
      }
      throw error;
    }
  }
  return result;
}
