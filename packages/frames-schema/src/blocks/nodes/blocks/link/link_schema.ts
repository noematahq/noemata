import { ts } from '@noemata/tinyschema';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Schema } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  asExpressibleSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { TextContentProps } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import { textBoxSchemaFields } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { PositionedIconInput } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { positionedIconInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BoxProps } from '../layout_options.ts';
import type { ExpressibleControlVariant } from '../constants.ts';
import { expressibleControlVariantSchema } from '../constants.ts';
import { isExpression } from '../../../expression.ts';
import type { ExpressibleParams } from '../frame_reference.ts';
import { expressibleParamsSchema } from '../frame_reference.ts';

/**
 * The target fields of the `route` arm: a route plus the params filling its
 * `{Name}` segments. The everyday form.
 *
 * A literal `route` is checked offline: its `{Name}` segments against the
 * `params` keys, and the route against the route trie. An expression `route`
 * is checked for missing params when it renders.
 */
export interface LinkRouteFields {
  // TODO: clean up links to an inherited route under an owning frame. The core detections pack
  // builds each route as `{{#if owner}}{{owner}}/{{/if}}+/detections/…` with `@expr/handlebars`; a
  // route link should take the owning frame and the route without a template.
  /**
   * Route, optionally with `{Name}` segments (e.g. `services/{ServiceName}`).
   * Other segments are frame id text: an encoded segment
   * (`@opentelemetry/services/GET%20%2Fapi`) is decoded before the route is
   * encoded, so an expression can prefix an encoded frame id, e.g.
   * `{ "@expr/handlebars": "{{Home}}/+/detections/{Workflow}" }`.
   */
  route: ExpressibleString;
  /**
   * Values for the route's `{Name}` segments, **decoded** (a raw
   * `GET /api/products`, not `GET%20%2Fapi%2Fproducts`); any extra key becomes
   * a query param.
   */
  params?: ExpressibleParams;
}

/** The target fields of the `frame_id` arm. The frame id is already encoded. */
export interface LinkFrameIdFields {
  /** Frame id, segment-encoded. An empty value renders no link. */
  frame_id: ExpressibleString;
  /** Query params appended to the frame URL. */
  query?: ExpressibleParams;
}

/** The target fields of the `to` arm — an arbitrary URL, in-app or external. */
interface LinkUrlFields {
  url: ExpressibleString;
  /** Params appended as the query string. */
  query?: ExpressibleParams;
}

/** The target fields of the `file` arm: a workspace file to open in the file editor. */
export interface LinkFileFields {
  /**
   * Workspace path of the file. A literal path that does not start with `@`
   * resolves against the directory of the file that declares the link. An
   * expression must resolve to a workspace path. An empty value renders no link.
   */
  path: ExpressibleString;
}

/** The target fields of the `ref` arm: an entry of a workflows, resources, or connectors file. */
export interface LinkRefFields {
  /**
   * Entry ref, `<workspace path>#<name>`. The path resolves like the `file`
   * arm's `path`. The editor opens the file's `.overrides.json` overlay when
   * the overlay defines the entry, and the base file otherwise, at the entry.
   * An empty value renders no link.
   */
  ref: ExpressibleString;
}

/**
 * A link target as {@link fromExternalVariant} unpacks it.
 *
 * The `route` and `frame_id` arms name a frame, so they are the only ones that
 * can be *current*: they resolve to a frame id, which the frame being rendered
 * can be compared against. A URL or a file names no frame.
 */
export type LinkTargetVariant =
  | { type: 'route'; value: LinkRouteFields }
  | { type: 'frame_id'; value: LinkFrameIdFields }
  | { type: 'to'; value: LinkUrlFields }
  | { type: 'file'; value: LinkFileFields }
  | { type: 'ref'; value: LinkRefFields };

/**
 * How a link renders.
 *
 * - `inline` (default) — underlined text in the first chart color, as tall as
 *   its text and followed by a chevron, an external-link icon for an external
 *   URL, or a file icon for a file target.
 * - `button` — a button-styled link with the height of a control of its `size`.
 */
export type LinkDisplay = 'inline' | 'button';

const linkDisplaySchema = ts.exact<LinkDisplay>()(
  blocksDocument.def('LinkDisplay', ts.string(['inline', 'button'])),
);

type ExpressibleLinkDisplay = Expressible<LinkDisplay>;

const expressibleLinkDisplaySchema: Schema<ExpressibleLinkDisplay> = asExpressibleSchema(
  'ExpressibleLinkDisplay',
  linkDisplaySchema,
);

/**
 * `@block/link`'s own props, carried by every target arm: the props of
 * `@block/text`, and how the link displays. The box props apply to the anchor,
 * and the other text props to the text inside the anchor.
 */
type LinkStyleProps = BoxProps &
  TextContentProps & {
    /** Defaults to `inline`. See {@link LinkDisplay}. */
    display?: ExpressibleLinkDisplay;
    /**
     * Icon beside the text. Without it, an `inline` link ends in a chevron, an
     * external-link icon for an external URL, or a file icon for a file target.
     * `false` hides that icon.
     */
    icon?: false | PositionedIconInput;
    /** Style of a `button` link, as on `@block/button`. Defaults to `secondary`. */
    variant?: ExpressibleControlVariant;
  };

/** `@block/link`'s `route` arm: the target fields plus the link's own props. */
type BlockLinkRouteProps = LinkRouteFields & LinkStyleProps;

/** `@block/link`'s `frame_id` arm. */
type BlockLinkFrameIdProps = LinkFrameIdFields & LinkStyleProps;

/** `@block/link`'s `to` arm. */
type BlockLinkToProps = LinkUrlFields & LinkStyleProps;

/** `@block/link`'s `file` arm. */
type BlockLinkFileProps = LinkFileFields & LinkStyleProps;

/** `@block/link`'s `ref` arm. */
type BlockLinkRefProps = LinkRefFields & LinkStyleProps;

type BlockLinkInputRoute = { route: BlockLinkRouteProps };

/**
 * The `frame_id`, `to`, `file`, and `ref` arms accept a bare string as
 * the target, and use that string as the link text. The `route` arm has no
 * shorthand because its route may contain `{Name}` segments that would render
 * as literal braces.
 */
type BlockLinkInputFrameId = { frame_id: ExpressibleString | BlockLinkFrameIdProps };
type BlockLinkInputTo = { to: ExpressibleString | BlockLinkToProps };
type BlockLinkInputFile = { file: ExpressibleString | BlockLinkFileProps };
type BlockLinkInputRef = { ref: ExpressibleString | BlockLinkRefProps };

/**
 * Input for `@block/link` — one target arm, whose payload carries the target,
 * the link's text, and the link's own props.
 *
 * Everything rides inside the arm rather than beside it, so each wrapper holds
 * exactly one key and the whole input is a tagged union: a validator descends
 * into the branch whose key is present.
 */
export type BlockLinkInput =
  | BlockLinkInputRoute
  | BlockLinkInputFrameId
  | BlockLinkInputTo
  | BlockLinkInputFile
  | BlockLinkInputRef;

export type BlockLink = {
  '@block/link': BlockLinkInput;
};

const linkStyleProps = {
  ...textBoxSchemaFields,
  display: expressibleLinkDisplaySchema,
  icon: ts.oneOf([ts.boolean(false), positionedIconInputSchema]),
  variant: expressibleControlVariantSchema,
};

const blockLinkInputRouteSchema = ts.exact<BlockLinkInputRoute>()(
  blocksDocument.def(
    'BlockLinkInputRoute',
    ts.robject({
      route: ts.exact<BlockLinkRouteProps>()(
        blocksDocument.def(
          'BlockLinkRouteProps',
          ts.object(
            { route: expressibleStringSchema, params: expressibleParamsSchema, ...linkStyleProps },
            { required: ['route', 'text'], additionalProperties: false },
          ),
        ),
      ),
    }),
  ),
);

const blockLinkInputFrameIdSchema = ts.exact<BlockLinkInputFrameId>()(
  blocksDocument.def(
    'BlockLinkInputFrameId',
    ts.robject({
      frame_id: ts.oneOf([
        expressibleStringSchema,
        ts.exact<BlockLinkFrameIdProps>()(
          blocksDocument.def(
            'BlockLinkFrameIdProps',
            ts.object(
              {
                frame_id: expressibleStringSchema,
                query: expressibleParamsSchema,
                ...linkStyleProps,
              },
              { required: ['frame_id', 'text'], additionalProperties: false },
            ),
          ),
        ),
      ]),
    }),
  ),
);

const blockLinkInputToSchema = ts.exact<BlockLinkInputTo>()(
  blocksDocument.def(
    'BlockLinkInputTo',
    ts.robject({
      to: ts.oneOf([
        expressibleStringSchema,
        ts.exact<BlockLinkToProps>()(
          blocksDocument.def(
            'BlockLinkToProps',
            ts.object(
              { url: expressibleStringSchema, query: expressibleParamsSchema, ...linkStyleProps },
              { required: ['url', 'text'], additionalProperties: false },
            ),
          ),
        ),
      ]),
    }),
  ),
);

const blockLinkInputFileSchema = ts.exact<BlockLinkInputFile>()(
  blocksDocument.def(
    'BlockLinkInputFile',
    ts.robject({
      file: ts.oneOf([
        expressibleStringSchema,
        ts.exact<BlockLinkFileProps>()(
          blocksDocument.def(
            'BlockLinkFileProps',
            ts.object(
              { path: expressibleStringSchema, ...linkStyleProps },
              { required: ['path', 'text'], additionalProperties: false },
            ),
          ),
        ),
      ]),
    }),
  ),
);

const blockLinkInputRefSchema = ts.exact<BlockLinkInputRef>()(
  blocksDocument.def(
    'BlockLinkInputRef',
    ts.robject({
      ref: ts.oneOf([
        expressibleStringSchema,
        ts.exact<BlockLinkRefProps>()(
          blocksDocument.def(
            'BlockLinkRefProps',
            ts.object(
              { ref: expressibleStringSchema, ...linkStyleProps },
              { required: ['ref', 'text'], additionalProperties: false },
            ),
          ),
        ),
      ]),
    }),
  ),
);

export const blockLinkSchema = ts.exact<BlockLink>()(
  blocksDocument.def(
    'BlockLink',
    ts.robject({
      '@block/link': ts.taggedUnion([
        blockLinkInputRouteSchema,
        blockLinkInputFrameIdSchema,
        blockLinkInputToSchema,
        blockLinkInputFileSchema,
        blockLinkInputRefSchema,
      ]),
    }),
  ),
);

/**
 * A row-scoped link slot — `@block/table`'s row `link`, `@block/waffle`'s cell
 * `link`. Same arms as `@block/link`, carrying a per-row `label`, no
 * `display` or `size`, and no child.
 *
 * Each arm also takes a bare string shorthand — the route, frame id, or URL — which
 * `@block/link` cannot offer because its arm has to hold the text child.
 */
interface RowLinkRouteProps extends LinkRouteFields {
  /**
   * Accessible name for the anchor, evaluated per row (may reference row
   * fields). The whole row *is* the link, so this is the anchor's accessible
   * name only — it is not shown visually. Defaults to the target when omitted;
   * provide it for a meaningful name.
   */
  label?: ExpressibleString;
}

interface RowLinkFrameIdProps extends LinkFrameIdFields {
  label?: ExpressibleString;
}

interface RowLinkToProps extends LinkUrlFields {
  label?: ExpressibleString;
}

interface RowLinkFileProps extends LinkFileFields {
  label?: ExpressibleString;
}

interface RowLinkRefProps extends LinkRefFields {
  label?: ExpressibleString;
}

type RowLinkRoute = { route: string | RowLinkRouteProps };
type RowLinkFrameId = { frame_id: ExpressibleString | RowLinkFrameIdProps };
type RowLinkTo = { to: ExpressibleString | RowLinkToProps };
type RowLinkFile = { file: ExpressibleString | RowLinkFileProps };
type RowLinkRef = { ref: ExpressibleString | RowLinkRefProps };

export type RowLinkTarget = RowLinkRoute | RowLinkFrameId | RowLinkTo | RowLinkFile | RowLinkRef;

/**
 * The target arms, each with its string shorthand, plus `extra` fields in the
 * object form of every arm. `LinkTarget` and `RowLinkTarget` share them.
 */
function linkTargetArmSchemas<E extends Record<string, Schema<ExpressibleString>>>(
  prefix: string,
  extra: E,
) {
  return [
    blocksDocument.def(
      `${prefix}Route`,
      ts.robject({
        route: ts.oneOf([
          ts.string(),
          ts.object(
            { route: expressibleStringSchema, params: expressibleParamsSchema, ...extra },
            { required: ['route'], additionalProperties: false },
          ),
        ]),
      }),
    ),
    blocksDocument.def(
      `${prefix}FrameId`,
      ts.robject({
        frame_id: ts.oneOf([
          expressibleStringSchema,
          ts.object(
            { frame_id: expressibleStringSchema, query: expressibleParamsSchema, ...extra },
            { required: ['frame_id'], additionalProperties: false },
          ),
        ]),
      }),
    ),
    blocksDocument.def(
      `${prefix}To`,
      ts.robject({
        to: ts.oneOf([
          expressibleStringSchema,
          ts.object(
            { url: expressibleStringSchema, query: expressibleParamsSchema, ...extra },
            { required: ['url'], additionalProperties: false },
          ),
        ]),
      }),
    ),
    blocksDocument.def(
      `${prefix}File`,
      ts.robject({
        file: ts.oneOf([
          expressibleStringSchema,
          ts.object(
            { path: expressibleStringSchema, ...extra },
            { required: ['path'], additionalProperties: false },
          ),
        ]),
      }),
    ),
    blocksDocument.def(
      `${prefix}Ref`,
      ts.robject({
        ref: ts.oneOf([
          expressibleStringSchema,
          ts.object(
            { ref: expressibleStringSchema, ...extra },
            { required: ['ref'], additionalProperties: false },
          ),
        ]),
      }),
    ),
  ];
}

export const rowLinkTargetSchema = ts.exact<RowLinkTarget>()(
  blocksDocument.def(
    'RowLinkTarget',
    ts.taggedUnion(linkTargetArmSchemas('RowLink', { label: expressibleStringSchema })),
  ),
);

type LinkTargetRoute = { route: string | LinkRouteFields };
type LinkTargetFrameId = { frame_id: ExpressibleString | LinkFrameIdFields };
type LinkTargetTo = { to: ExpressibleString | LinkUrlFields };
type LinkTargetFile = { file: ExpressibleString | LinkFileFields };
type LinkTargetRef = { ref: ExpressibleString | LinkRefFields };

/**
 * A link target without text, for a block whose own content becomes the link,
 * such as a panel title. Same arms and string shorthands as a row link.
 */
export type LinkTarget =
  LinkTargetRoute | LinkTargetFrameId | LinkTargetTo | LinkTargetFile | LinkTargetRef;

export const linkTargetSchema = ts.exact<LinkTarget>()(
  blocksDocument.def('LinkTarget', ts.taggedUnion(linkTargetArmSchemas('LinkTarget', {}))),
);

/** A row link's arm, with its string shorthand expanded to the object form. */
export type NormalizedRowLink =
  | { type: 'route'; value: RowLinkRouteProps }
  | { type: 'frame_id'; value: RowLinkFrameIdProps }
  | { type: 'to'; value: RowLinkToProps }
  | { type: 'file'; value: RowLinkFileProps }
  | { type: 'ref'; value: RowLinkRefProps };

/**
 * Unpack a row link's arm and expand its shorthand.
 *
 * Pure — no hooks — so it is safe anywhere.
 */
export function normalizeRowLink(link: RowLinkTarget): NormalizedRowLink {
  const variant = fromExternalVariant(link);
  // The shorthands other than `route`'s are an `ExpressibleString`, so an
  // expression object is still the shorthand — only a plain object is the
  // full form.
  const isShorthand = (value: unknown): value is ExpressibleString =>
    typeof value === 'string' || isExpression(value);
  switch (variant.type) {
    case 'route': {
      const value = variant.value;
      return { type: 'route', value: typeof value === 'string' ? { route: value } : value };
    }
    case 'frame_id': {
      const value = variant.value;
      return { type: 'frame_id', value: isShorthand(value) ? { frame_id: value } : value };
    }
    case 'to': {
      const value = variant.value;
      return { type: 'to', value: isShorthand(value) ? { url: value } : value };
    }
    case 'file': {
      const value = variant.value;
      return { type: 'file', value: isShorthand(value) ? { path: value } : value };
    }
    case 'ref': {
      const value = variant.value;
      return { type: 'ref', value: isShorthand(value) ? { ref: value } : value };
    }
  }
}

/** `@block/link`'s arm, with a shorthand expanded to its object form. */
export type NormalizedBlockLink =
  | { type: 'route'; value: BlockLinkRouteProps }
  | { type: 'frame_id'; value: BlockLinkFrameIdProps }
  | { type: 'to'; value: BlockLinkToProps }
  | { type: 'file'; value: BlockLinkFileProps }
  | { type: 'ref'; value: BlockLinkRefProps };

/**
 * Unpack `@block/link`'s arm and expand its shorthand.
 *
 * A shorthand arm carries no text, so the target doubles as the link's text —
 * the same default a row link applies when its `label` is omitted.
 *
 * Pure — no hooks — so it is safe anywhere.
 */
export function normalizeBlockLink(input: BlockLinkInput): NormalizedBlockLink {
  const variant = fromExternalVariant(input);
  if (variant.type === 'route') {
    return variant;
  }
  const value = variant.value;
  if (typeof value !== 'string' && !isExpression(value)) {
    return { type: variant.type, value } as NormalizedBlockLink;
  }
  switch (variant.type) {
    case 'frame_id':
      return { type: 'frame_id', value: { frame_id: value, text: value } };
    case 'to':
      return { type: 'to', value: { url: value, text: value } };
    case 'file':
      return { type: 'file', value: { path: value, text: value } };
    case 'ref':
      return { type: 'ref', value: { ref: value, text: value } };
  }
}
