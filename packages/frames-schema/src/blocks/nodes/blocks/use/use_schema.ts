import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  templateUseInputReferenceTextSchema,
  templateUseReferenceProperties,
  type TemplateUseInputReferenceText,
  type TemplateUseReference,
} from '../../../../templates/use_template_input_schema.ts';
import { nodeIdSchema } from '../node_id_schema.ts';

/** The expanded form of a `@block/use` — `TemplateUseReference` plus a node id. */
interface BlockUseReference extends TemplateUseReference {
  /**
   * Stable, view-unique alias registered onto the use site's node (see
   * `engine.getNodeById`), so this instance is addressed and reported by name
   * rather than by its positional path. It names the use site, not the template:
   * a template instantiated more than once cannot declare a literal id itself,
   * so each call site names its own instance.
   */
  id?: string;
}

/** A bare ref, or the expanded `{ ref, params, id }` form. */
export type BlockUseInput = TemplateUseInputReferenceText | BlockUseReference;

// params: ts.any() defeats strict Equal check
export const blockUseInputSchema: Definition<BlockUseInput> = blocksDocument.def(
  'BlockUseInput',
  ts.oneOf([
    templateUseInputReferenceTextSchema,
    ts.object(
      { ...templateUseReferenceProperties(), id: nodeIdSchema },
      { required: ['ref'], additionalProperties: false },
    ),
  ]),
);

export type BlockUse = {
  '@block/use': BlockUseInput;
};

export const blockUseSchema = ts.exact<BlockUse>()(
  blocksDocument.def(
    'BlockUse',
    ts.robject({
      '@block/use': ts.lazy(() => blockUseInputSchema),
    }),
  ),
);

/**
 * `@block/use_lazy` takes the same input as `@block/use` and loads the
 * referenced template file when the node renders.
 */
export type BlockUseLazy = {
  '@block/use_lazy': BlockUseInput;
};

export const blockUseLazySchema = ts.exact<BlockUseLazy>()(
  blocksDocument.def(
    'BlockUseLazy',
    ts.robject({
      '@block/use_lazy': ts.lazy(() => blockUseInputSchema),
    }),
  ),
);
