import type { JSONSchemaObjectType, JSONSchemaType } from '@noemata/tinyschema';
import { DURATION_PATTERN } from '@noemata/std/duration.ts';
import type { TemplateDefinition } from '../templates/templates_definition.ts';
import { hasDefault, SECRET_FORMAT } from '../templates/template_parameters.ts';
import {
  parameterKeyOf,
  type FormConfigure,
  type FormField,
  type FormFieldInput,
} from './form_definition.ts';

/** A schema with a `type`, as opposed to a reference or a combinator. */
type JSONSchemaTypeObject = Extract<JSONSchemaType, { type: string }>;

/** The template's `configure`, or the form derived from its parameters; `null` for a reference template. */
export function effectiveConfigure(definition: TemplateDefinition<unknown>): FormConfigure | null {
  if ('reference' in definition) {
    return null;
  }
  return definition.partial.configure ?? deriveFormConfigure(definition.partial.parameters);
}

/**
 * Derives a form from a template's parameter schema, for a template without
 * `configure`. One field per property, in schema order, keyed `params.<name>`:
 *
 * - a string with `enum` is a `select`; `format: "secret"` is a `secret`;
 *   `format: "date"` or `"date-time"` is a `date`; `format: "duration"` or
 *   the duration pattern is a `duration`; any other string is `text` and retains its `pattern`
 * - `number` is `number`, with `minimum` and `maximum`; `multipleOf: 1` makes it an integer
 * - `boolean` is `confirm`
 * - an array of strings with `items.enum` is a `multiselect`
 *
 * A property of another shape, such as an object or an array without `enum`,
 * has no field. A template with such a parameter declares `configure`.
 */
export function deriveFormConfigure(parameters: JSONSchemaObjectType): FormConfigure {
  const required = new Set(parameters.required ?? []);
  return {
    form: {
      fields: Object.entries(parameters.properties).flatMap(([key, property]) => {
        const field = deriveFormField(key, property, required.has(key));
        return field === null ? [] : [field];
      }),
    },
  };
}

function deriveFormField(
  key: string,
  property: JSONSchemaType,
  required: boolean,
): FormField | null {
  if (!('type' in property)) {
    return null;
  }
  const kind = deriveFieldKind(property);
  if (kind === null) {
    return null;
  }
  return {
    key: parameterKeyOf(key),
    title: key,
    ...(property.description !== undefined && { description: property.description }),
    ...(required && !hasDefault(property) && { required: true }),
    ...kind,
  };
}

function deriveFieldKind(property: JSONSchemaTypeObject): FormFieldInput | null {
  const defaultValue = property.default;
  switch (property.type) {
    case 'string': {
      if (property.enum !== undefined) {
        return {
          select: {
            options: property.enum.map((value) => ({ value })),
            ...(typeof defaultValue === 'string' && { default: defaultValue }),
          },
        };
      }
      const withDefault = typeof defaultValue === 'string' ? { default: defaultValue } : {};
      if (property.format === SECRET_FORMAT) {
        return { secret: {} };
      }
      if (property.format === 'date' || property.format === 'date-time') {
        return { date: withDefault };
      }
      if (property.format === 'duration' || property.pattern === DURATION_PATTERN) {
        return { duration: withDefault };
      }
      return {
        text: {
          ...withDefault,
          ...(property.pattern !== undefined && { pattern: property.pattern }),
        },
      };
    }
    case 'number':
      return {
        number: {
          ...(typeof defaultValue === 'number' && { default: defaultValue }),
          ...(property.minimum !== undefined && { minimum: property.minimum }),
          ...(property.maximum !== undefined && { maximum: property.maximum }),
          ...(property.multipleOf === 1 && { integer: true }),
        },
      };
    case 'boolean':
      return { confirm: { ...(typeof defaultValue === 'boolean' && { default: defaultValue }) } };
    case 'array': {
      const items = property.items;
      if (
        typeof items !== 'object' ||
        Array.isArray(items) ||
        !('type' in items) ||
        items.type !== 'string' ||
        items.enum === undefined
      ) {
        return null;
      }
      return {
        multiselect: {
          options: items.enum.map((value) => ({ value })),
          ...(Array.isArray(defaultValue) &&
            defaultValue.every((value) => typeof value === 'string') && {
              default: defaultValue,
            }),
        },
      };
    }
    default:
      return null;
  }
}
