import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  asExpressibleSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ExpressibleIconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { expressibleIconTypeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxSizeProps } from '../layout_options.ts';
import { boxSizeSchemaFields } from '../layout_options.ts';

/**
 * Context key under which the block binds its search text into the `options`
 * expression's scope while `lazy` — reference it as
 * `{ "@expr/get_context": "_search" }` (the `@expr/autocomplete` pattern).
 */
export const OPTION_SEARCH_CONTEXT_KEY = '_search';

/** One selectable entry. */
export type BlockOptionItem = {
  /** Selection value written to `selected`. */
  value: ExpressibleString;
  /** Display text; the label falls back to `value` when omitted. */
  title?: ExpressibleString;
  /** Icon shown before the label — a Lucide name, or a language value. */
  icon?: ExpressibleIconType;
};

const blockOptionItemSchema = ts.exact<BlockOptionItem>()(
  blocksDocument.def(
    'BlockOptionItem',
    ts.object(
      {
        value: expressibleStringSchema,
        title: expressibleStringSchema,
        icon: expressibleIconTypeSchema,
      },
      { required: ['value'], additionalProperties: false },
    ),
  ),
);

export type ExpressibleBlockOptionItems = Expressible<BlockOptionItem[]>;

export const expressibleBlockOptionItemsSchema = ts.exact<ExpressibleBlockOptionItems>()(
  asExpressibleSchema('BlockOptionItems', ts.array(blockOptionItemSchema)),
);

/** How the closed trigger renders. */
export type BlockOptionDisplay = 'full' | 'icon_only';

const blockOptionDisplaySchema = ts.exact<BlockOptionDisplay>()(
  blocksDocument.def('BlockOptionDisplay', ts.string({ enum: ts.enum('full', 'icon_only') })),
);

/**
 * `true` enables search; the object form also sets the search input's own
 * placeholder (distinct from the control `placeholder`, which is the
 * empty-selection text).
 */
type BlockOptionSearchable = boolean | { placeholder: ExpressibleString };

const blockOptionSearchableSchema = ts.exact<BlockOptionSearchable>()(
  blocksDocument.def(
    'BlockOptionSearchable',
    ts.oneOf([
      ts.boolean(),
      ts.object(
        { placeholder: expressibleStringSchema },
        { required: ['placeholder'], additionalProperties: false },
      ),
    ]),
  ),
);

/**
 * `true` allows the empty selection; the object form also names what the
 * empty state *means* — the trigger shows `empty_label` as a value (not a
 * muted prompt) while nothing is selected, e.g. "All services" on a filter.
 */
type BlockOptionClearable = boolean | { empty_label: ExpressibleString };

const blockOptionClearableSchema = ts.exact<BlockOptionClearable>()(
  blocksDocument.def(
    'BlockOptionClearable',
    ts.oneOf([
      ts.boolean(),
      ts.object(
        { empty_label: expressibleStringSchema },
        { required: ['empty_label'], additionalProperties: false },
      ),
    ]),
  ),
);

type BlockOptionPropsBase = BoxSizeProps & {
  options: ExpressibleBlockOptionItems;
  /**
   * Resolve `options` only while the dropdown is open (default false — eager,
   * so the closed trigger always has the selected item's title/icon). Meant
   * for query-backed sources: the block binds its search text into the
   * expression's scope as `_search` while lazy, and the last resolved list is
   * retained after close. Lazy forces `clearable`: the full option set is
   * never known, so a minimum-one-selection contract can't be upheld.
   */
  lazy?: boolean;
  /** Prompt shown while nothing is selected; the accessible label in `icon_only` display. */
  placeholder?: ExpressibleString;
  /**
   * Typing in the trigger searches the options (default false). Eager options
   * are filtered client-side; lazy options are expected to read the search
   * text via the `_search` context binding. Ignored in `icon_only` display,
   * whose trigger has no text input.
   */
  searchable?: BlockOptionSearchable;
  /**
   * The empty selection is a legal state, with a clear affordance (default
   * false). The object form names the empty state (`empty_label`). Forced on
   * by `lazy`.
   */
  clearable?: BlockOptionClearable;
  /**
   * `full` (default) shows the selected label(s); `icon_only` collapses the
   * trigger to the selected item's icon (single-select) or a
   * `chevrons-up-down` fallback, with `placeholder` as the accessible label.
   */
  display?: BlockOptionDisplay;
};

const blockOptionPropsBaseFields = {
  ...boxSizeSchemaFields,
  options: expressibleBlockOptionItemsSchema,
  lazy: ts.boolean(),
  placeholder: expressibleStringSchema,
  searchable: blockOptionSearchableSchema,
  clearable: blockOptionClearableSchema,
  display: blockOptionDisplaySchema,
};

/**
 * Pin "lazy forces `clearable`" at the schema level: a bag with `lazy: true`
 * may not author `clearable: false` (`true` and the `empty_label` form stay
 * legal). Attached as a raw `if`/`then` fragment (like the serializer, the
 * validator passes plain JSON Schema through).
 */
const lazyForcesClearable = {
  if: {
    type: 'object',
    required: ['lazy'],
    properties: { lazy: { const: true } },
  },
  then: { properties: { clearable: { not: { const: false } } } },
};

function blockOptionBagSchema<T>(name: string, selectedSchema: Schema<T>) {
  return blocksDocument.def(
    name,
    ts.defaults(
      lazyForcesClearable,
      ts.object(
        {
          ...blockOptionPropsBaseFields,
          selected: selectedSchema,
        },
        { required: ['options'], additionalProperties: false },
      ),
    ),
  );
}

type BlockOptionSingleInput = {
  single: BlockOptionPropsBase & {
    /** Bindable selected value. Omitted → local in-memory state. */
    selected?: Expressible<string>;
  };
};

const expressibleStringArraySchema = ts.exact<Expressible<string[]>>()(
  asExpressibleSchema('BlockOptionMultipleSelected', ts.array(ts.string())),
);

type BlockOptionMultipleInput = {
  multiple: BlockOptionPropsBase & {
    /** Bindable selected values. Omitted → local in-memory state. */
    selected?: Expressible<string[]>;
  };
};

export type BlockOptionInput = BlockOptionSingleInput | BlockOptionMultipleInput;

export type BlockOption = {
  '@block/option': BlockOptionInput;
};

export const blockOptionSchema = ts.exact<BlockOption>()(
  blocksDocument.def(
    'BlockOption',
    ts.robject({
      '@block/option': ts.taggedUnion([
        ts.robject({
          single: blockOptionBagSchema('BlockOptionSingleProps', expressibleStringSchema),
        }),
        ts.robject({
          multiple: blockOptionBagSchema('BlockOptionMultipleProps', expressibleStringArraySchema),
        }),
      ]),
    }),
  ),
);
