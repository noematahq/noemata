import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredFragments } from '../helpers/authored_fragments.ts';

const RENAMES: ReadonlyMap<string, string> = new Map([
  ['@expr/from_secret', '@expr/secret'],
  ['@expr/workflows', '@expr/from_workflows'],
]);

/** Renames expression discriminator keys while retaining the surrounding JSON text. */
export function upgradeExpressionNames(file: File): File {
  return editAuthoredFragments(file, ({ key, input, path, site }, set) => {
    const renamed = RENAMES.get(key);
    if (renamed !== undefined) {
      if (Object.hasOwn(site, renamed)) {
        throw new AuthoredFileError(
          file,
          path,
          `both ${key} and ${renamed} are present; choose one before upgrading.`,
        );
      }
      set(path, undefined);
      set([...path.slice(0, -1), renamed], input);
    }
  });
}
