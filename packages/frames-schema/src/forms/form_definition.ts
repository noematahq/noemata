import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import type { Block } from '../blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../blocks/nodes/blocks/block_schema_ref.ts';
import {
  expressibleBlockOptionItemsSchema,
  type ExpressibleBlockOptionItems,
} from '../blocks/nodes/blocks/option/option_schema.ts';
import {
  asExpressibleSchema,
  expressibleBooleanSchema,
  expressibleNumberSchema,
  expressibleStringSchema,
  type Expressible,
  type ExpressibleBoolean,
  type ExpressibleNumber,
  type ExpressibleString,
} from '../blocks/nodes/expressible.ts';
import { blocksDocument } from '../schema_documents.ts';
import { TEMPLATE_PARAMETER_NAME_PATTERN } from '../templates/template_parameters.ts';

/** The key prefix of a field that fills a template parameter. */
export const PARAMETER_KEY_PREFIX = 'params.';

/** A field key: a template parameter name after `params.`, or a form-local name. */
const FORM_FIELD_KEY_PATTERN = new RegExp(
  `^(params\\.)?${TEMPLATE_PARAMETER_NAME_PATTERN.source.slice(1)}`,
);

/** The template parameter that the field key fills, or `null` for a form-local field. */
export function parameterNameOf(key: string): string | null {
  return key.startsWith(PARAMETER_KEY_PREFIX) ? key.slice(PARAMETER_KEY_PREFIX.length) : null;
}

/** The field key that fills the template parameter `name`. */
export function parameterKeyOf(name: string): string {
  return `${PARAMETER_KEY_PREFIX}${name}`;
}

/** Properties shared by every form field. */
export interface FormFieldBase {
  /**
   * `params.<name>` fills the template parameter `<name>`. Another key names
   * a form-local value, which hosts do not pass to the template.
   */
  key: string;
  /** Field label. */
  title?: string;
  description?: string;
  /** Whether the field must be filled. Defaults to false. */
  required?: boolean;
  /**
   * Heading of the field's group. A heading shows above the first field of
   * each run of consecutive fields with the same group.
   */
  group?: string;
  /** Rendered with the field in hosts that render blocks. */
  preview?: Block;
}

/** A field whose only option is a string default. */
interface StringDefault {
  default?: ExpressibleString;
}

/**
 * The kind of a form field, keyed by its name. A `default` is compiled in the
 * form context, so it can read other fields; an unedited field follows it.
 */
export type FormFieldInput =
  | {
      text: StringDefault & {
        placeholder?: string;
        /** An ECMAScript regular expression that the text value must match. */
        pattern?: string;
      };
    }
  | {
      number: {
        default?: ExpressibleNumber;
        /** Inclusive lower bound. */
        minimum?: number;
        /** Inclusive upper bound. */
        maximum?: number;
        /** Whether only integers are accepted. Defaults to false. */
        integer?: boolean;
      };
    }
  /** A calendar date (`2026-10-21`) or a date-time with a zone (`2026-10-21T09:30:00Z`). */
  | { date: StringDefault }
  /** A positive integer count with a unit (`ms`, `s`, `m`, `h`, `d`), such as `5m`. */
  | { duration: StringDefault }
  | { select: StringDefault & { options: ExpressibleBlockOptionItems } }
  | { multiselect: { options: ExpressibleBlockOptionItems; default?: Expressible<string[]> } }
  | { confirm: { default?: ExpressibleBoolean } }
  /** A credential, stored as a secret and bound to the parameter with `@expr/secret`. */
  | { secret: Record<string, never> };

/** One form field: the base fields plus one key naming its kind. */
export type FormField = FormFieldBase & FormFieldInput;

export const FORM_FIELD_KINDS = [
  'text',
  'number',
  'date',
  'duration',
  'select',
  'multiselect',
  'confirm',
  'secret',
] as const;

/** The kinds a {@link FormField} can have. */
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

/** Fields shown together on one wizard step. */
export interface FormStep {
  title: string;
  description?: string;
  fields: FormField[];
  /** Rendered with the step in hosts that render blocks. */
  preview?: Block;
}

/**
 * Describes how a host collects template parameters, either in one form or in
 * wizard steps. Hosts that cannot render blocks ignore `preview` values.
 */
export type FormConfigure =
  | { wizard: { steps: FormStep[]; preview?: Block } }
  | { form: { fields: FormField[]; preview?: Block } };

const expressibleStringArraySchema = ts.exact<Expressible<string[]>>()(
  asExpressibleSchema('FormMultiselectDefault', ts.array(ts.string())),
);

const previewSchema: Schema<Block> = blockSchemaRef;

const baseProperties = {
  key: ts.string({ pattern: FORM_FIELD_KEY_PATTERN.source }),
  title: ts.string(),
  description: ts.string(),
  required: ts.boolean(),
  group: ts.string(),
  preview: previewSchema,
};

const stringDefault = { default: expressibleStringSchema };

const closed = { additionalProperties: false } as const;

/** A field variant: the shared properties plus the kind's own bag under its name. */
function fieldVariant<K extends FormFieldKind, P>(kind: K, props: Schema<P>) {
  return blocksDocument.def(
    `FormField${kind[0]!.toUpperCase()}${kind.slice(1)}`,
    ts.object(
      { ...baseProperties, [kind]: props } as typeof baseProperties & Record<K, Schema<P>>,
      { required: ['key', kind], additionalProperties: false },
    ),
  );
}

export const formFieldSchema: Definition<FormField> = blocksDocument.def(
  'FormField',
  ts.oneOf([
    fieldVariant(
      'text',
      ts.object({ ...stringDefault, placeholder: ts.string(), pattern: ts.string() }, closed),
    ),
    fieldVariant(
      'number',
      ts.object(
        {
          default: expressibleNumberSchema,
          minimum: ts.number(),
          maximum: ts.number(),
          integer: ts.boolean(),
        },
        closed,
      ),
    ),
    fieldVariant('date', ts.object(stringDefault, closed)),
    fieldVariant('duration', ts.object(stringDefault, closed)),
    fieldVariant(
      'select',
      ts.object(
        { ...stringDefault, options: expressibleBlockOptionItemsSchema },
        { required: ['options'], ...closed },
      ),
    ),
    fieldVariant(
      'multiselect',
      ts.object(
        { options: expressibleBlockOptionItemsSchema, default: expressibleStringArraySchema },
        { required: ['options'], ...closed },
      ),
    ),
    fieldVariant('confirm', ts.object({ default: expressibleBooleanSchema }, closed)),
    fieldVariant('secret', ts.object({}, closed)),
  ]),
);

const formFieldsSchema = ts.array(formFieldSchema);

export const formStepSchema: Definition<FormStep> = blocksDocument.def(
  'FormStep',
  ts.object(
    {
      title: ts.string(),
      description: ts.string(),
      fields: formFieldsSchema,
      preview: previewSchema,
    },
    { required: ['title', 'fields'], ...closed },
  ),
);

export const formConfigureSchema: Definition<FormConfigure> = blocksDocument.def(
  'FormConfigure',
  ts.taggedUnion([
    ts.robject({
      wizard: ts.object(
        { steps: ts.array(formStepSchema), preview: previewSchema },
        { required: ['steps'], ...closed },
      ),
    }),
    ts.robject({
      form: ts.object(
        { fields: formFieldsSchema, preview: previewSchema },
        { required: ['fields'], ...closed },
      ),
    }),
  ]),
);

/** The title and description of the step that wraps a template's single form. */
export const CONFIGURE_STEP = { title: 'Configure', description: "Set the template's parameters." };

/** Returns configured wizard steps, or wraps a single form in a `Configure` step. */
export function formStepsOf(configure: FormConfigure): FormStep[] {
  return 'wizard' in configure
    ? configure.wizard.steps
    : [
        {
          ...CONFIGURE_STEP,
          fields: configure.form.fields,
          ...(configure.form.preview !== undefined && { preview: configure.form.preview }),
        },
      ];
}

/** The fields of a configuration, in order, across wizard steps. */
export function formFieldsOf(configure: FormConfigure): FormField[] {
  return 'wizard' in configure
    ? configure.wizard.steps.flatMap((step) => step.fields)
    : configure.form.fields;
}
