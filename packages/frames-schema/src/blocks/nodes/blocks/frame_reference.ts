import { ts } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  expressibleStringSchema,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../schema_documents.ts';

/**
 * Params for a navigation target, each value expressible so it can be derived
 * from the surrounding context (a per-row target in a table, say). On a route
 * target they fill the route's `{Name}` segments and any extra becomes a query
 * param; on a URL target they are all query params.
 */
export type ExpressibleParams = Record<string, ExpressibleString>;

export const expressibleParamsSchema = ts.exact<ExpressibleParams>()(
  blocksDocument.def(
    'ExpressibleParams',
    ts.object({}, { additionalProperties: ts.lazy(() => expressibleStringSchema) }),
  ),
);

/**
 * Reference a frame by its route, which may carry `{Name}` segments, plus the
 * `params` filling them. The params are substituted and each segment is
 * percent-encoded (`encodeFrameIdSegments`) to form the frame id, so a param
 * value carrying a `/` or a `%` round-trips.
 *
 * `route` is a literal, never an expression: the `{Name}` segments it declares
 * are checked against the `params` keys statically, and `validateFrameLinks`
 * resolves it against the route trie offline. Both checks need the route
 * before render.
 */
export interface RouteReference {
  /** Route, optionally with `{Name}` segments (e.g. `services/{ServiceName}`). */
  route: string;
  /**
   * Values for the route's `{Name}` segments, **decoded** (a raw
   * `GET /api/products`, not `GET%20%2Fapi%2Fproducts`); any extra keys become
   * the target's query params.
   */
  params?: ExpressibleParams;
}

/**
 * Reference a frame by its frame id: the URL path of the frame, with its
 * segments already percent-encoded
 * (e.g. `services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder`),
 * as `getFrameId()` and `encodeFrameIdSegments` produce it. The id is resolved
 * verbatim and never re-encoded, so this is the form for any producer that
 * holds a frame id (a copied block, a notebook cell's `frame` fence) rather
 * than a route plus decoded params.
 *
 * The id may be an expression, for a page that reads the frame id from data,
 * such as the frame a detection describes. Offline route validation does not
 * check frame ids.
 */
export interface FrameIdReference {
  /** Frame id, already segment-encoded. */
  frame_id: ExpressibleString;
}

// An empty literal id would reach the router and fail there instead of at
// authoring time, where the document pointer is known.
const expressibleFrameIdSchema = ts.exact<ExpressibleString>()(
  asExpressibleSchema('ExpressibleFrameId', ts.string({ minLength: 1 })),
);

/** Open route fields for composition with a child block. */
export const routeReferencePropsSchema = ts.exact<RouteReference>()(
  blocksDocument.def(
    'RouteReferenceProps',
    ts.object({ route: ts.string(), params: expressibleParamsSchema }, { required: ['route'] }),
  ),
);

export const routeReferenceSchema = ts.exact<RouteReference>()(
  blocksDocument.def(
    'RouteReference',
    ts.allOf([routeReferencePropsSchema], { unevaluatedProperties: false }),
  ),
);

/** Open frame id fields for composition with a child block. */
export const frameIdReferencePropsSchema = ts.exact<FrameIdReference>()(
  blocksDocument.def('FrameIdReferenceProps', ts.robject({ frame_id: expressibleFrameIdSchema })),
);

export const frameIdReferenceSchema = ts.exact<FrameIdReference>()(
  blocksDocument.def(
    'FrameIdReference',
    ts.allOf([frameIdReferencePropsSchema], { unevaluatedProperties: false }),
  ),
);
