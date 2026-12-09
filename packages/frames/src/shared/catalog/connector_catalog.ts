import { utf8 } from '@uwdata/flechette';
import type { ConnectorCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import {
  CATALOG_ROW_COLUMNS,
  catalogFileFields,
  catalogErrors,
  catalogPlan,
  rowsWithErrors,
  type CatalogKind,
} from './catalog_kind.ts';

/** Entries in `*.connectors.json` files. */
export const CONNECTOR_CATALOG: CatalogKind<ConnectorCatalogRow> = {
  expression: '@expr/from_connectors',
  async list(catalogs, filter, signal, options) {
    const [{ entries, errors }, plan] = await Promise.all([
      catalogs.listConnectors(filter),
      catalogPlan(catalogs, 'connectors', filter, signal, options),
    ]);
    return rowsWithErrors(
      catalogs,
      entries.map((entry): ConnectorCatalogRow => ({
        ...catalogFileFields(entry.path, entry.ref, entry.name, entry.fileFrame),
        Enabled: entry.enabled,
        Change: plan.changes.get(entry.ref) ?? null,
        Template: entry.template,
        Description: entry.description,
        Error: null,
      })),
      catalogErrors(errors),
      plan.errors,
      (fields, error) => ({
        ...fields,
        Enabled: null,
        Change: null,
        Template: null,
        Description: null,
        Error: error,
      }),
    );
  },
  columns: {
    ...CATALOG_ROW_COLUMNS,
    Template: utf8(),
    Description: utf8(),
  },
};
