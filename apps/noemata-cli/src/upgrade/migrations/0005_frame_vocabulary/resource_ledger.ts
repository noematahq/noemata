import type { File } from '@noemata/cwd/file_system';
import { textContents, withHash } from '@noemata/cwd/file_system';
import {
  deserializeTableLedger,
  ledgerTableOf,
} from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import { UpgradeError } from '../../upgrade_errors.ts';
import { isObject } from '../../helpers/authored_json.ts';

/** Converts ledger format 2 without changing object names, expressions, or installation progress. */
export function upgradeResourceLedger(file: File): File {
  const table = ledgerTableOf(file.path);
  if (table === null) {
    throw new UpgradeError(`Unexpected resource ledger path: ${file.path}`);
  }
  const value: unknown = JSON.parse(textContents(file.contents));
  if (
    !isObject(value) ||
    !Array.isArray(value.resources) ||
    (value.format !== 2 && value.format !== 3)
  ) {
    throw new UpgradeError(
      `${file.path}: unsupported resource ledger format. Use a dedicated migration.`,
    );
  }
  if (value.format === 3) {
    deserializeTableLedger(table, textContents(file.contents));
    return file;
  }
  for (const resource of value.resources) {
    if (!isObject(resource) || Object.keys(resource).length !== 1) {
      throw new UpgradeError(`${file.path}: invalid resource ledger entry.`);
    }
    const fields: unknown = Object.values(resource)[0];
    if (!isObject(fields) || typeof fields.host !== 'string' || Object.hasOwn(fields, 'frame_id')) {
      throw new UpgradeError(
        `${file.path}: expected a format 2 resource with host and no frame_id.`,
      );
    }
    fields.frame_id = fields.host;
    delete fields.host;
  }
  value.format = 3;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  deserializeTableLedger(table, text);
  return withHash({ path: file.path, contents: { string: text } });
}
