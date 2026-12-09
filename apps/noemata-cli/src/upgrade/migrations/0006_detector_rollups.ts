import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { isObject } from '../helpers/authored_json.ts';
import { editAuthoredWorkflows } from '../helpers/authored_workflows.ts';

export const DETECTOR_ROLLUPS_MIGRATION = '2026-10-27-detector-rollups';

/** Removes retired detector storage settings and starts a new state generation for direct declarations. */
export function upgradeDetectorRollups(file: File): File {
  return editAuthoredWorkflows(file, (entry, path, set, template) => {
    if (!isObject(entry.execute)) {
      return;
    }
    const wrapped = isObject(entry.execute.detect);
    const detect = wrapped ? entry.execute.detect : entry.execute;
    if (!isObject(detect)) {
      return;
    }
    const burn = detect.burn_rate;
    if (isObject(burn) && ('bad' in burn || 'total' in burn)) {
      throw new AuthoredFileError(
        file,
        path,
        `choose an SLI measure for this burn-rate detector, replace bad/total with sli, and increment the workflow version. Custom SQL is not converted into SLI measures. Repair this workspace or add a dedicated file migration before retrying.`,
      );
    }
    for (const kind of ['changes', 'burn_rate']) {
      const detector = detect[kind];
      if (!isObject(detector)) {
        continue;
      }
      const retired = ['component_store', 'source_retention'].filter((key) =>
        Object.hasOwn(detector, key),
      );
      if (retired.length === 0) {
        continue;
      }
      if (template || file.path.endsWith('.overrides.json')) {
        throw new AuthoredFileError(
          file,
          path,
          `remove ${retired.join(', ')} and increment every affected workflow's effective version. Prepare explicit replacements or a dedicated migration for template and override consumers.`,
        );
      }
      const version = entry.version ?? 1;
      if (
        typeof version !== 'number' ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        version >= Number.MAX_SAFE_INTEGER
      ) {
        throw new AuthoredFileError(
          file,
          path,
          `invalid workflow version; set a positive integer before upgrading.`,
        );
      }
      for (const key of retired) {
        set([...path, 'execute', ...(wrapped ? ['detect'] : []), kind, key], undefined);
      }
      set([...path, 'version'], version + 1);
    }
  });
}
