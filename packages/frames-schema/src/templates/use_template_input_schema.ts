import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../schema_documents.ts';

// `TemplateUseInput` is the input shape of the `@block/use` / `@expr/use`
// nodes, so it belongs to the blocks document even though it lives here —
// ownership follows the reference graph, not the directory.

/**
 * Declared apart from `use_template.ts` — its runtime half pulls in the whole
 * block and expression graph, and `@expr/use` would otherwise drag that in
 * while the expression graph is still initialising, leaving the `Expressible*`
 * slots unbound depending on which module the bundle entered first (see
 * `blocks/nodes/expressible.ts`).
 */
export type TemplateUseInputReferenceText = string;

export const templateUseInputReferenceTextSchema = ts.exact<TemplateUseInputReferenceText>()(
  blocksDocument.def('TemplateUseInputReferenceText', ts.string()),
);

interface TemplateUseParameters {
  [x: string]: unknown;
}

/** The expanded form of a use input — a template ref plus the params bound into it. */
export interface TemplateUseReference {
  ref: TemplateUseInputReferenceText;
  params?: TemplateUseParameters;
}

export type TemplateUseInput = TemplateUseInputReferenceText | TemplateUseReference;

/**
 * Property schemas of {@link TemplateUseReference}, so a node that adds a field
 * of its own — `@block/use`'s `id` — restates neither. Returns a fresh record
 * per call; the caller owns the object it spreads into.
 */
export function templateUseReferenceProperties(): {
  ref: typeof templateUseInputReferenceTextSchema;
  params: Schema<TemplateUseParameters>;
} {
  return {
    ref: templateUseInputReferenceTextSchema,
    params: ts.object({}, { additionalProperties: ts.any() }),
  };
}

// params: ts.any() defeats strict Equal check
export const templateUseInputSchema: Definition<TemplateUseInput> = blocksDocument.def(
  'TemplateUseInput',
  ts.oneOf([
    templateUseInputReferenceTextSchema,
    ts.object(templateUseReferenceProperties(), { required: ['ref'], additionalProperties: false }),
  ]),
);
