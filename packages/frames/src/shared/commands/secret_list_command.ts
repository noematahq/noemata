import type { SecretCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { ListResult } from '@noemata/frames-schema/commands/list_specs.ts';
import { SECRET_CATALOG } from '../catalog/secret_catalog.ts';
import { describeSecretLine } from '../secrets/describe_secret_line.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { listCatalog, type ListContext } from './list_commands.ts';

/**
 * Lists the secret declarations in `store` with the status of each
 * credential, as `@expr/from_secrets` lists them.
 */
export function listSecrets(
  store: FrameStore,
  context: ListContext,
): Promise<ListResult<SecretCatalogRow>> {
  return listCatalog(store, context, SECRET_CATALOG, (rows) =>
    rows.map((row) =>
      describeSecretLine({
        path: row.Path,
        local: row.Local,
        revision: row.Revision,
        env: row.Env,
        status: row.Status,
      }),
    ),
  );
}
