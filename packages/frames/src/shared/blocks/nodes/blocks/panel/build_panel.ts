import type {
  Height,
  JustifyContent,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ResolvedTextInput } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import type { Element, Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ElementPanel } from '@noemata/frames/shared/blocks/nodes/blocks/panel/panel_element.ts';
import type { PanelProps } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_props.ts';
import type { BoxOverflow } from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useDeclaredId } from '../../../runtime/hooks/use_declared_id.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useRowLinkTarget } from '../link/use_link_target.ts';
import { textBlockWithDefaults, type TextDefaults } from '../text/text_defaults.ts';
import { elementResult, type Reducer, type ReducerResult } from '../../../runtime/reducer.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { inspectable, sizedBoundary, type InspectableOptions } from '../inspectable/inspectable.ts';
import { stepsToPx } from '../steps.ts';

/**
 * The panel's default height: it consumes its (flex, fixed-height) grid cell
 * unless the author sizes it. Read by both the element {@link buildPanelElement}
 * emits and the `fill` {@link panelBoundary} derives.
 */
const DEFAULT_PANEL_HEIGHT = 'fill' satisfies Height;

/** Resolved panel props — every one already evaluated, ready for the element. */
interface ResolvedPanelProps {
  /** Header block, already coerced from the title input by the caller. */
  title?: Block;
  /**
   * `@block/tooltip` carrying the authored description, which it resolves
   * itself, with its info icon sized to the title text.
   */
  description?: Block;
  /** Header controls block, passed through unresolved (blocks reduce as children). */
  aside?: Block;
  /** Target of the title link; omitted when no link is authored or it resolves empty. */
  link?: ResolvedLinkTarget;
  padding?: Spacing;
  gap?: Spacing;
  justifyContent?: JustifyContent;
  width?: Width;
  height?: Height;
  chrome?: boolean;
  overflow?: BoxOverflow;
}

const DEFAULT_TITLE_STYLE: TextDefaults = { size: 'md', white_space: 'nowrap' };

/**
 * A block's own panel defaults, applied only where the author set nothing —
 * for a viz whose body is denser than a generic card (a `@block/stat` tile has
 * to fit label, reading, and delta in one grid row). `chrome: false` still
 * zeroes the inset: dropping the surface drops its padding whatever the block
 * would otherwise prefer.
 */
export interface PanelDefaults {
  padding?: Spacing;
  /** Inset when the panel sits on an elevated surface. Defaults to `none`. */
  elevatedPadding?: Spacing;
  gap?: Spacing;
  /** Style of the title. Defaults to `md` text on one line. */
  title?: TextDefaults;
}

/**
 * Build the `@element/panel` (wrapped as the inspect boundary) from resolved
 * props and an already-reduced body node. Shared by `@block/panel` and every
 * viz block, so the two render identically.
 *
 * Pure: the caller resolves and memoizes the props (including the title block)
 * so a re-render with unchanged props keeps the same child identities and the
 * engine doesn't re-resolve them. The inspect boundary's authored `source` is
 * stamped by the engine at snapshot time (it owns the render-tree walk), not
 * here.
 *
 * `height` defaults to `fill` so the panel consumes its (flex, fixed-height)
 * grid cell. An authored value always wins over a {@link PanelDefaults}.
 */
export function buildPanelElement(
  panelProps: ResolvedPanelProps,
  body: Node,
  defaults: PanelDefaults = {},
  actions?: Node,
): ElementPanel {
  const height = panelProps.height ?? DEFAULT_PANEL_HEIGHT;
  const chrome = panelProps.chrome ?? true;

  const panel: ElementPanel = {
    '@element/panel': {
      chrome,
      ...(panelProps.link !== undefined && { link: panelProps.link }),
      padding: panelProps.padding ?? (chrome ? (defaults.padding ?? 'lg') : 'none'),
      ...(panelProps.padding === undefined &&
        chrome && { elevatedPadding: defaults.elevatedPadding ?? 'none' }),
      gap: panelProps.gap ?? defaults.gap ?? 'md',
      ...(panelProps.justifyContent !== undefined && {
        justifyContent: panelProps.justifyContent,
      }),
      ...(panelProps.width !== undefined && { width: panelProps.width }),
      height,
      overflow: panelProps.overflow ?? 'scroll',
      children: {
        ...(panelProps.title !== undefined && { title: panelProps.title }),
        ...(panelProps.description !== undefined && { description: panelProps.description }),
        ...(panelProps.aside !== undefined && { aside: panelProps.aside }),
        ...(actions !== undefined && { actions }),
        body,
      },
    },
  };

  return panel;
}

/**
 * Returns the inspect boundary options for a panel. `fill` reflects the
 * panel's authored dimensions, with {@link DEFAULT_PANEL_HEIGHT} for an unset
 * height. A static authored row count becomes a pixel height.
 */
export function panelBoundary(props: PanelProps): InspectableOptions {
  const { width, height } = props;
  const fixed =
    typeof height === 'string' && height !== 'auto' && height !== 'fill'
      ? stepsToPx(height)
      : undefined;
  return {
    ...sizedBoundary({ width, height: height ?? DEFAULT_PANEL_HEIGHT }),
    ...(fixed !== undefined && { height: fixed }),
  };
}

/**
 * Resolve a block's authored {@link PanelProps} for {@link buildPanelElement}.
 * The one resolution both `@block/panel` and every viz block run, so a new
 * panel prop reaches both without either drifting.
 */
export function useResolvedPanelProps(
  props: PanelProps,
  titleStyle: TextDefaults = DEFAULT_TITLE_STYLE,
): ResolvedPanelProps {
  const [title, padding, gap, justifyContent, width, height, link] = useAsyncValue([
    useExpressionValue<ResolvedTextInput>(props.title),
    useExpressionValue(props.padding),
    useExpressionValue(props.gap),
    useExpressionValue<JustifyContent>(props.justify_content),
    useExpressionValue<Width>(props.width),
    useExpressionValue<Height>(props.height),
    useRowLinkTarget(props.link),
  ]);

  return useMemo((): ResolvedPanelProps => {
    const titleBlock = textBlockWithDefaults(title, titleStyle);
    return {
      ...(titleBlock !== undefined && { title: titleBlock }),
      ...(props.description !== undefined && {
        description: { '@block/tooltip': { content: props.description, size: titleStyle.size } },
      }),
      ...(props.aside !== undefined && { aside: props.aside }),
      ...(link !== null && { link }),
      ...(padding !== undefined && { padding }),
      ...(gap !== undefined && { gap }),
      ...(justifyContent !== undefined && { justifyContent }),
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
      ...(props.chrome !== undefined && { chrome: props.chrome }),
      ...(props.content_overflow !== undefined && { overflow: props.content_overflow }),
    };
  }, [
    title,
    titleStyle,
    props.description,
    props.aside,
    link,
    padding,
    gap,
    justifyContent,
    width,
    height,
    props.chrome,
    props.content_overflow,
  ]);
}

/**
 * A viz reducer's output when it also publishes a subtree context — e.g.
 * `@block/table`'s `as` outputs — or contributes controls to the panel
 * header. The `context` becomes the panel node's context, so the block's
 * descendants (a `click` drawer, cell/link blocks) see its bindings;
 * `actions` renders in the header after `aside`. A reducer with neither
 * returns the bare element instead.
 */
export interface VizReduction<U extends Element> {
  element: U;
  context?: Context;
  actions?: Node;
  /**
   * Panel defaults that depend on resolved props (a stat's `compact`), merged
   * over {@link VizPanelOptions.defaults}. They apply only inside the boundary,
   * so they cannot change the panel's declared `fill`.
   */
  defaults?: PanelDefaults;
}

function isVizReduction<U extends Element>(
  reduced: U | VizReduction<U>,
): reduced is VizReduction<U> {
  // Safe discriminant: an `Element` is always keyed `@element/*`, never
  // literally `element`, so only a `VizReduction` has an `element` property.
  return 'element' in reduced;
}

/** Per-block wiring for {@link createVizPanelReducer}. */
export interface VizPanelOptions<P> {
  /**
   * Where the panel props sit on the block input. Defaults to the input itself;
   * a block whose input is an external variant carries them inside the tag, and
   * passes {@link variantPanelProps}.
   */
  getPanelProps?: (props: P) => PanelProps;
  /**
   * Where the declared `id` sits. Defaults to a top-level `id`; the engine
   * registers it as this node's declared-id alias.
   */
  getId?: (props: P) => string | undefined;
  /** Spacing this block prefers over the panel's own. See {@link PanelDefaults}. */
  defaults?: PanelDefaults;
}

/**
 * The sole variant's value, or `undefined` when the input isn't a well-formed
 * external variant.
 *
 * TOTAL on purpose: the extractors below run in the part of
 * {@link createVizPanelReducer} that must not fail (see its doc), so a malformed
 * input has to fall through to the reduction inside the boundary — which calls
 * `fromExternalVariant` itself and reports the same error from a node the
 * boundary survives. Throwing here would lose the boundary for the one input
 * shape most likely to need inspecting.
 */
function soleVariantValue<P extends object>(input: P): object | undefined {
  const keys = Object.keys(input);
  return keys.length === 1 ? (input[keys[0] as keyof P] as object) : undefined;
}

/** Panel props of a block whose input is an external variant (`@block/plot`, `@block/arc`). */
export function variantPanelProps<P extends object>(input: P): PanelProps {
  return (soleVariantValue(input) ?? {}) as PanelProps;
}

/** Declared `id` of a block whose input is an external variant — same position as the panel props. */
export function variantId<P extends object>(input: P): string | undefined {
  return (soleVariantValue(input) as { id?: string } | undefined)?.id;
}

/**
 * Wrap a viz block reducer so its element always renders inside an
 * `@element/panel` (the inspect boundary). A block that wants its body bare
 * authors no header props and `chrome: false`, which strips the surface but
 * keeps the boundary — so `id`, inspect, and sizing behave the same either way.
 *
 * The inner reducer produces the bare viz element (or a {@link VizReduction}
 * when it also publishes a subtree context) and only reads the viz props; the
 * panel props are resolved here, around it.
 */
export function createVizPanelReducer<P extends object, U extends Element>(
  reduce: (props: P) => U | VizReduction<U>,
  options: VizPanelOptions<P> = {},
): Reducer<P> {
  const getPanelProps = options.getPanelProps ?? ((props: P) => props as PanelProps);
  const getId = options.getId ?? ((props: P) => (props as { id?: string }).id);

  return {
    reduce(props: P): ReducerResult {
      const authored = getPanelProps(props);
      useDeclaredId(getId(props));
      // Everything that can throw or suspend — the viz reduction and the panel
      // props — is deferred into the boundary's own node, so what runs here
      // reads props and cannot fail and the boundary always renders. Both
      // extractors are total for the same reason (see `soleVariantValue`).
      return elementResult(
        inspectable(() => {
          const reduced = reduce(props);
          const body = isVizReduction(reduced) ? reduced.element : reduced;
          const context = isVizReduction(reduced) ? reduced.context : undefined;
          const actions = isVizReduction(reduced) ? reduced.actions : undefined;
          const defaults =
            isVizReduction(reduced) && reduced.defaults !== undefined
              ? { ...options.defaults, ...reduced.defaults }
              : options.defaults;
          const panelProps = useResolvedPanelProps(authored, defaults?.title);
          return elementResult(buildPanelElement(panelProps, body, defaults, actions), context);
        }, panelBoundary(authored)),
      );
    },
  };
}
