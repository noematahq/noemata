import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { linkTargetSchema, type LinkTarget } from '../link/link_schema.ts';

/** A notification shown after a redirect navigates, keyed by its level. */
export type RedirectNotification =
  { success: { message: ExpressibleString } } | { error: { message: ExpressibleString } };

const redirectNotificationSchema = ts.exact<RedirectNotification>()(
  blocksDocument.def(
    'RedirectNotification',
    ts.taggedUnion([
      blocksDocument.def(
        'RedirectNotificationSuccess',
        ts.robject({
          success: ts.object(
            { message: expressibleStringSchema },
            { required: ['message'], additionalProperties: false },
          ),
        }),
      ),
      blocksDocument.def(
        'RedirectNotificationError',
        ts.robject({
          error: ts.object(
            { message: expressibleStringSchema },
            { required: ['message'], additionalProperties: false },
          ),
        }),
      ),
    ]),
  ),
);

/** Props for `@block/redirect`. */
export interface BlockRedirectProps {
  /** The page, URL, file, or entry to navigate to, with the arms of a link target. */
  target: LinkTarget;
  /** Shown as a notification once the redirect navigates. */
  notify?: RedirectNotification;
}

export type BlockRedirect = {
  '@block/redirect': BlockRedirectProps;
};

export const blockRedirectSchema = ts.exact<BlockRedirect>()(
  blocksDocument.def(
    'BlockRedirect',
    ts.robject({
      '@block/redirect': ts.exact<BlockRedirectProps>()(
        blocksDocument.def(
          'BlockRedirectProps',
          ts.object(
            { target: ts.lazy(() => linkTargetSchema), notify: redirectNotificationSchema },
            { required: ['target'], additionalProperties: false },
          ),
        ),
      ),
    }),
  ),
);
