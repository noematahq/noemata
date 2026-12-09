import { bool, list, utf8 } from '@uwdata/flechette';
import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { resourceTableRef } from '../db/resources/declared_resources.ts';
import {
  CATALOG_ROW_COLUMNS,
  catalogFileFields,
  catalogErrors,
  catalogPlan,
  rowsWithErrors,
  type CatalogKind,
} from './catalog_kind.ts';

/** Entries in `*.resources.json` files. A rollup is one row; its variants are not listed. */
export const RESOURCE_CATALOG: CatalogKind<ResourceCatalogRow> = {
  expression: '@expr/from_resources',
  async list(catalogs, filter, signal, options) {
    const [{ entries, errors }, plan] = await Promise.all([
      catalogs.listResources(filter),
      catalogPlan(catalogs, 'resources', filter, signal, options),
    ]);
    return rowsWithErrors(
      catalogs,
      entries.map((entry): ResourceCatalogRow => ({
        ...catalogFileFields(entry.path, entry.ref, entry.name, entry.fileFrame),
        Enabled: entry.enabled,
        Change: plan.changes.get(entry.ref) ?? null,
        Kind: entry.kind,
        Table: entry.table,
        Binding: resourceTableRef(entry.fileFrame.frameDocumentId, entry.table),
        Async: entry.async,
        Importers: entry.importers,
        Definition: entry.definition,
        Error: null,
      })),
      catalogErrors(errors),
      plan.errors,
      (fields, error) => ({
        ...fields,
        Enabled: null,
        Change: null,
        Kind: null,
        Table: null,
        Binding: null,
        Async: null,
        Importers: null,
        Definition: null,
        Error: error,
      }),
    );
  },
  columns: {
    ...CATALOG_ROW_COLUMNS,
    Kind: utf8(),
    Table: utf8(),
    Binding: utf8(),
    Async: bool(),
    Importers: list(utf8()),
    Definition: 'json',
  },
};
