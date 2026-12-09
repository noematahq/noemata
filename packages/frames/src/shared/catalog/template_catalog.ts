import { utf8 } from '@uwdata/flechette';
import type { TemplateCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { TemplateKind } from '@noemata/frames-schema/templates/templates_definition.ts';
import { effectiveConfigure } from '@noemata/frames-schema/forms/derive_form_configure.ts';
import { formStepsOf } from '@noemata/frames-schema/forms/form_definition.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import {
  CATALOG_FILE_COLUMNS,
  catalogFileFields,
  catalogErrors,
  rowsWithErrors,
  type CatalogKind,
} from './catalog_kind.ts';

/** Lists public templates from `*.templates.json` files. */
export const TEMPLATE_CATALOG: CatalogKind<TemplateCatalogRow> = {
  expression: '@expr/from_templates',
  async list(catalogs, filter) {
    const { entries, errors } = await catalogs.listTemplates(filter);
    return rowsWithErrors(
      catalogs,
      entries.map(({ definition, ...entry }): TemplateCatalogRow => {
        const { body, parameters } =
          'partial' in definition
            ? { body: definition.partial.template, parameters: definition.partial.parameters }
            : { body: definition.reference, parameters: null };
        const configure = effectiveConfigure(definition);
        return {
          ...catalogFileFields(entry.path, entry.ref, entry.name, entry.fileFrame),
          Kind: entry.kind,
          Description: templateDescriptionOf(entry.kind, body, parameters),
          Parameters: parameters,
          Configure: configure,
          Steps: configure === null ? [] : formStepsOf(configure),
          Error: null,
        };
      }),
      catalogErrors(errors),
      [],
      (fields, error) => ({
        ...fields,
        Kind: null,
        Description: null,
        Parameters: null,
        Configure: null,
        Steps: null,
        Error: error,
      }),
    );
  },
  columns: {
    ...CATALOG_FILE_COLUMNS,
    Kind: utf8(),
    Description: utf8(),
    Parameters: 'json',
    Configure: 'json',
    Steps: 'json',
  },
};

/** Returns a connector body's `description` or a template's `parameters.description`. */
export function templateDescriptionOf(
  kind: TemplateKind,
  body: unknown,
  parameters: JSONSchemaObjectType | null,
): string | null {
  if (kind === 'connector' && isPlainObject(body) && typeof body.description === 'string') {
    return body.description;
  }
  return typeof parameters?.description === 'string' ? parameters.description : null;
}
