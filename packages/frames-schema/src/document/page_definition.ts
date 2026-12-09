import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockPageInput } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import { blockPageInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import { iconTypeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import { pagesDocument } from '../schema_documents.ts';
import type { WithBlock } from '../blocks/nodes/blocks/with_block.ts';
import { withBlockSchema } from '../blocks/nodes/blocks/with_block.ts';
import {
  pageTemplatesDefinitionSchema,
  type PageTemplatesDefinition,
} from '../templates/templates_definition.ts';
import { SECTION_KEY_PATTERN } from './section_key.ts';
import { frameSettingsSchema, type FrameSettings } from './frame_settings.ts';
import { provenanceSchema, type Provenance } from './provenance.ts';

/**
 * A Page is a top-level, addressable document that supplies a block-based UI but
 * **no data view of its own**. It renders against the view of the nearest frame
 * in its route chain (itself's `*.frame.json` if one exists at the same id, else
 * the nearest ancestor frame), so many pages can share a single compiled view —
 * the reason a page exists at all is to add a route over an existing frame
 * without paying for another view compilation.
 *
 * Pages carry no `params`: route params are owned exclusively by frames and
 * inherited through the chain. A page's route path may therefore only use
 * `{Param}` segments an ancestor frame already owns (enforced offline).
 */
export interface PageDefinition {
  /**
   * Relative path to the generated JSON Schema for page documents (written to
   * `.data/schemas/page.json` in the project). Lets editors validate and
   * autocomplete `*.page.json`. Optional on hand-authored pages.
   */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  /**
   * Display title for this page. Supports Handlebars template syntax
   * (e.g. `"Logs: {{ServiceName}}"`). What search and the navigation list the
   * route under, and what the route renders as its heading.
   */
  title: string;
  /**
   * Icon shown beside the title in frame search and navigation: a name as in
   * `@block/icon`'s `icon_type` (e.g. `siren`), or `{ "file": … }` naming an
   * SVG file, or `{ "file": { "light": …, "dark": … } }` naming one SVG file
   * per color mode. A file path starting with `@` is a workspace path; any
   * other path resolves against the page file's folder.
   */
  icon?: IconSource;
  /** The routes under this page. See {@link PageRoutes}. */
  routes?: PageRoutes;
  /**
   * How this route renders — today just the default time window. Applied over
   * the settings inherited from the page's frame chain, so a page can narrow
   * the window its view source declares. See {@link FrameSettings}.
   */
  settings?: FrameSettings;
  templates?: PageTemplatesDefinition;
  /**
   * The page UI. Always rendered inside an `@block/page` wrapper. Accepts any
   * {@link Block} (an `@block/page` block renders as-is; any other block is the
   * page's content and is wrapped) or a bare {@link BlockPageInput}. Normalize
   * with {@link normalizePageContent} before rendering.
   */
  page: Block | BlockPageInput;
}

/**
 * The routes under a page: what fills its `@block/outlet`, and which one does
 * so at the page's own URL.
 */
export interface PageRoutes {
  /**
   * The {@link children} key shown in this page's `@block/outlet` at this
   * page's own URL.
   *
   * Resolved in place, so a page's own URL and that child's URL render the same
   * tree — in the app, `noemata run`, `noemata screenshot`, and
   * `validate` alike.
   */
  default?: string;
  /**
   * Routes under this page, keyed by the URL segment that reaches them. Each
   * renders in this page's `@block/outlet` while this page stays mounted around
   * it. See {@link PageSection}.
   */
  children: Record<string, PageSection>;
}

/**
 * One route under a page, rendered in that page's `@block/outlet`: a title and
 * the block to render, inline (`{ "title": …, "@block/use": … }`) or under
 * `block`. The same shape a tab of `@block/tabs` has, so moving a tab to a
 * route of its own is a move rather than a rewrite.
 *
 * A section declares no view and renders against whatever view its page renders
 * against, which is what lets every section of a hub share one compiled view and
 * one runtime. It declares no `templates` either: it resolves `@block/use` and
 * `@expr/use` refs against its page's, so a `#/…` pointer resolves in the
 * document the section was authored in. A route that needs a view or a route
 * param of its own is a `*.frame.json` / `*.page.json` file, not a key.
 *
 * `title` is a plain string with Handlebars, like {@link PageDefinition.title}
 * rather than `@block/tabs`'s expressible one: search, breadcrumbs and
 * `noemata run` read it without a render to evaluate an expression in.
 */
export type PageSection = WithBlock<{ title: string }, Block>;

/**
 * Schema for {@link PageDefinition.page}: any {@link Block} or a bare
 * {@link BlockPageInput}.
 */
export const pageContentSchema = ts.anyOf([ts.lazy(() => blockSchema), blockPageInputSchema]);

const pageSectionSchema = withBlockSchema(
  'PageSection',
  ts.robject({ title: ts.string() }),
  ts.lazy(() => blockSchema),
);

/**
 * Schema for a `children` map: sections by key, each key a route segment.
 * Shared with the overlay format, which allows an empty map (`requireOne`) but
 * holds its keys to the same grammar.
 */
export function sectionsSchema(options: { requireOne: boolean }) {
  return ts.object(
    {},
    {
      additionalProperties: pageSectionSchema,
      propertyNames: ts.raw<string>({ type: 'string', pattern: SECTION_KEY_PATTERN }),
      ...(options.requireOne ? { minProperties: 1 } : {}),
    },
  );
}

const pageRoutesSchema = ts.exact<PageRoutes>()(
  pagesDocument.def(
    'PageRoutes',
    ts.object(
      {
        default: ts.string(),
        children: sectionsSchema({ requireOne: true }),
      },
      { required: ['children'], additionalProperties: false },
    ),
  ),
);

/** JSON Schema for {@link PageDefinition.icon}. */
const pageIconSchema = ts.exact<IconSource>()(
  pagesDocument.def(
    'PageIcon',
    ts.oneOf([
      iconTypeSchema,
      ts.robject({
        file: ts.oneOf([ts.string(), ts.robject({ light: ts.string(), dark: ts.string() })]),
      }),
    ]),
  ),
);

/** JSON Schema for a Page definition document. */
export const pageDefinitionSchema = ts.exact<PageDefinition>()(
  pagesDocument.def(
    'PageDefinition',
    ts.object(
      {
        $schema: ts.string(),
        provenance: provenanceSchema,
        title: ts.string(),
        icon: pageIconSchema,
        routes: pageRoutesSchema,
        settings: frameSettingsSchema,
        templates: pageTemplatesDefinitionSchema,
        page: pageContentSchema,
      },
      { required: ['title', 'page'], additionalProperties: false },
    ),
  ),
);
