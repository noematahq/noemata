import { utf8 } from '@uwdata/flechette';
import type { SecretCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { CredentialStatusError } from '../secrets/credential_status_error.ts';
import {
  CATALOG_FILE_COLUMNS,
  catalogFileFields,
  catalogErrors,
  catalogPlan,
  rowsWithErrors,
  type CatalogKind,
} from './catalog_kind.ts';

/** Declarations in `*.secret.json` files, with the status of each credential. */
export const SECRET_CATALOG: CatalogKind<SecretCatalogRow> = {
  expression: '@expr/from_secrets',
  async list(catalogs, filter, signal, options) {
    // TODO: catalog rows refresh after workspace changes, so credential status
    // stays stale after `secret set` or `secret delete` until a file changes.
    const [{ entries, errors }, plan] = await Promise.all([
      catalogs.listSecrets(filter, signal),
      catalogPlan(catalogs, 'secrets', filter, signal, options),
    ]);
    return rowsWithErrors(
      catalogs,
      entries.map((entry): SecretCatalogRow => {
        const row = {
          ...catalogFileFields(entry.path, entry.ref, entry.name, entry.fileFrame),
          Change: plan.changes.get(entry.ref) ?? null,
          Description: entry.description,
          Source: entry.source,
          Revision: entry.revision,
          Env: entry.env,
        };
        return entry.status === null
          ? { ...row, Status: null, Error: new CredentialStatusError().message }
          : { ...row, Status: entry.status, Error: null };
      }),
      catalogErrors(errors),
      plan.errors,
      (fields, error) => ({
        ...fields,
        Change: null,
        Description: null,
        Source: null,
        Revision: null,
        Env: null,
        Status: null,
        Error: error,
      }),
    );
  },
  columns: {
    ...CATALOG_FILE_COLUMNS,
    Change: utf8(),
    Description: utf8(),
    Source: utf8(),
    Revision: utf8(),
    Env: utf8(),
    Status: utf8(),
  },
};
