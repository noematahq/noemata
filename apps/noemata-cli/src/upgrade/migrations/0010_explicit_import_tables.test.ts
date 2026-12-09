import { expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { upgradeExplicitImportTables } from './0010_explicit_import_tables.ts';

const file = (value: unknown, path = '@frames/services/index.frame.json') =>
  withHash({ path, contents: { string: JSON.stringify(value, null, 2) } });

/** The message of the error upgrading `value` raises, or `accepted`. */
function refusal(value: unknown, schemaVersion = 15): string {
  try {
    upgradeExplicitImportTables(file(value), schemaVersion);
  } catch (error) {
    if (AuthoredFileError.is(error)) {
      return error.message;
    }
    throw error;
  }
  return 'accepted';
}

it('refuses an import that omits `tables` at the import', () => {
  expect(
    refusal({
      view: {
        imports: {
          '@opentelemetry/views/logs': { tables: ['logs'] },
          '@opentelemetry/views/traces': { where: "ServiceName = 'web'" },
        },
        tables: {},
      },
    }),
  ).toBe(
    '@frames/services/index.frame.json:9:38: the import of "@opentelemetry/views/traces" omits ' +
      '`tables`, and an import no longer takes every table of the imported view; list the ' +
      'tables the import takes in `tables`, then rerun the upgrade.',
  );
});

it('leaves imports that list or map their tables, other files, and newer schema versions unchanged', () => {
  const listed = file({
    view: {
      imports: {
        '@opentelemetry/views/logs': { tables: ['logs'] },
        '@core/views/detections': { tables: { detections: {} } },
      },
      tables: {},
    },
  });
  expect(upgradeExplicitImportTables(listed, 15)).toBe(listed);
  const overlay = file(
    { view: { imports: { '@opentelemetry/views/logs': { where: '1' } } } },
    '@frames/services/index.frame.overrides.json',
  );
  expect(upgradeExplicitImportTables(overlay, 15)).toBe(overlay);
  expect(refusal({ view: { imports: { '@opentelemetry/views/logs': {} }, tables: {} } }, 16)).toBe(
    'accepted',
  );
});
