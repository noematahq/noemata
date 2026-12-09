import { utf8 } from '@uwdata/flechette';
import { deploymentSettingsLeaves } from '@noemata/cwd/deployment/settings';
import { Table } from '@noemata/table/table.ts';

/**
 * Converts settings to a table with one row per leaf. Each key is its dotted
 * path.
 * String values stay unchanged, null values stay null, and other values
 * become JSON text. When `keys` is provided, the table contains only matching
 * keys in the order requested; unknown keys are omitted.
 */
export function settingsTable(settings: object, keys: readonly string[] | undefined): Table {
  const leaves = deploymentSettingsLeaves(settings);
  const listed = keys === undefined ? [...leaves.keys()] : keys.filter((key) => leaves.has(key));
  return Table.fromArrays(
    {
      key: listed,
      value: listed.map((key) => {
        const value = leaves.get(key);
        return value === null || typeof value === 'string' ? value : JSON.stringify(value);
      }),
    },
    { types: { key: utf8(), value: utf8() } },
  );
}
