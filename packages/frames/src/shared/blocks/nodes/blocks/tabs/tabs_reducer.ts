import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  ResolvedHrefTarget,
  ResolvedLinkTarget,
} from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { isResolvedFrameTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { normalizeTabLink } from '@noemata/frames-schema/blocks/nodes/blocks/tabs/tabs_schema.ts';
import type {
  ElementTabs,
  ElementTabsTrigger,
} from '@noemata/frames/shared/blocks/nodes/blocks/tabs/tabs_element.ts';
import type {
  BlockTabsInput,
  BlockTabsLinks,
  BlockTabsSelection,
} from '@noemata/frames-schema/blocks/nodes/blocks/tabs/tabs_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { extractWithBlock, useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { isFrameIdWithin } from '../../../../store/frame_id.ts';
import { RootFrameContext, useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { FrameIdContext } from '../../../runtime/route_context.ts';
import { routesOf } from '../../../../document/route_document.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useLinkTarget } from '../link/use_link_target.ts';
import { TABS_SLOT_KEY } from './tabs_slot_key.ts';

/**
 * Reducer for `@block/tabs`, whose two arms share a look and nothing else.
 *
 * Each arm runs its own hooks. Safe because the arm is fixed by the authored
 * JSON: a node is written as one or the other and never switches, so neither
 * side's hook order can shift underneath it.
 */
export default createBlockToElementReducer<BlockTabsInput, ElementTabs>((props) => {
  if ('links' in props) {
    return reduceLinks(props.links);
  }
  if ('children' in props) {
    return reduceChildren(props.children);
  }
  return reduceSelection(props.tabs);
});

/** In-page arm: resolve every label, hold the selection, render one child. */
function reduceSelection(props: BlockTabsSelection): ElementTabs {
  const items = props.items;

  const normalized = useMemo(
    () =>
      Object.entries(items).map(([id, item]) => {
        const { title, ...rest } = item;
        const entry = extractWithBlock(rest);
        // Cast needed: TS can't correlate variant type+value through a computed key.
        return { id, title, child: entry ? ({ [entry.type]: entry.value } as Block) : null };
      }),
    [items],
  );

  const titleScopes = useKeyedScopes(normalized.map((tab) => tab.id));
  const titles = useAsyncValue(
    normalized.map((tab) => titleScopes.run(tab.id, () => useExpressionValue<string>(tab.title))),
  );

  const [selectedTab, setSelectedTab] = useBindableState<string>(props.selected);
  const effectiveTab = selectedTab ?? normalized[0]?.id ?? '';

  const selectedChild = useMemo(
    () => normalized.find((tab) => tab.id === effectiveTab)?.child ?? null,
    [normalized, effectiveTab],
  );

  return {
    '@element/tabs': {
      selectedTab: effectiveTab,
      setSelectedTab,
      tabs: normalized.map((tab, index) => ({ key: tab.id, title: titles[index] })),
      // Key the selected content by tab id so each tab's subtree keeps a stable,
      // distinct node id (no cross-tab bleed of per-node state like reservations).
      children: selectedChild ? { [effectiveTab]: selectedChild } : {},
    },
  };
}

/** Where this render sits, as the two ids a navigating strip needs. */
interface RenderedRoute {
  /**
   * The route being shown — the section when one is, else the frame at the root
   * of this render, which is also the answer outside a route (a notebook, a
   * story). A page and the section filling its outlet are two routes over
   * one frame, so a strip comparing against the frame alone leaves every
   * trigger unmarked while the reader is in a section.
   */
  frameId: string | undefined;
  /** Frame id of the page at the root of this render, which a section's URL is built on. */
  pageFrameId: string | undefined;
}

/**
 * Read {@link RenderedRoute} off the context a render host publishes.
 *
 * Called before an arm resolves its own values, so the contexts subscribe on
 * the first cycle instead of behind a title or target that suspends.
 */
function useRenderedRoute(): RenderedRoute {
  const [frameId, rootFrame] = useAsyncValue([
    useOptionalContext(FrameIdContext),
    useOptionalContext(RootFrameContext),
  ]);
  const pageFrameId = rootFrame?.route?.frameId;
  return { frameId: frameId ?? pageFrameId, pageFrameId };
}

/**
 * The key of the trigger whose target contains `frameId`, deepest
 * first, or `undefined` when none does.
 *
 * Containment rather than equality, so a strip entry stays marked while the
 * reader is on a route nested below it; the longest matching target wins, so
 * only the most specific entry marks rather than every ancestor.
 */
function currentTriggerKey(
  keys: readonly string[],
  targets: readonly (ResolvedLinkTarget | null)[],
  frameId: string | undefined,
): string | undefined {
  if (frameId === undefined) {
    return undefined;
  }
  let currentKey: string | undefined;
  let deepest = -1;
  for (const [index, target] of targets.entries()) {
    if (target === null || !isResolvedFrameTarget(target)) {
      continue;
    }
    const id = target.frame_id;
    if (isFrameIdWithin(frameId, id) && id.length > deepest) {
      deepest = id.length;
      currentKey = keys[index];
    }
  }
  return currentKey;
}

/**
 * Navigating arm: resolve every trigger, and decide which one is current.
 *
 * Current-ness is settled here, against the route being rendered
 * ({@link RenderedRoute}) rather than by the component reading the URL.
 * Both sides come from the same encoder, so a trigger and the route agree on
 * spelling by construction, and the strip works in a notebook or a story where
 * there is no address bar.
 *
 * Targets resolve through `@block/link`'s own `useLinkTarget`, so a tab and a
 * link agree on what a frame reference means, and a structurally broken target
 * raises the same error from both — offline as well, via `validateFrameLinks`.
 */
function reduceLinks(props: BlockTabsLinks): ElementTabs {
  const { frameId } = useRenderedRoute();
  const items = props.items;
  // Keyed by position: a strip is an authored list, so a key that survives
  // reordering would buy nothing that re-resolving the trigger does not.
  const keys = items.map((_, index) => String(index));
  const scopes = useKeyedScopes(keys);

  // One scope per item, entered once: both of an item's values resolve inside
  // it, since a second `run` on the same key in one cycle would reset the hooks
  // the first laid down.
  const resolved = items.map((item, index) =>
    scopes.run(keys[index], () => {
      const target = normalizeTabLink(item);
      return {
        // A trigger with no `title` falls back to its route or frame id, the
        // way a row link's `label` does.
        title: useExpressionValue<string>(
          target.value.title ??
            (target.type === 'route' ? target.value.route : target.value.frame_id),
        ),
        target: useLinkTarget(target),
      };
    }),
  );
  // One unwrap for the whole strip. Two calls would let a pending title throw
  // before the targets were looked at, hiding a rejected one behind it —
  // `useAsyncValue` weighs errors above pending across everything it is given.
  const settled = useAsyncValue([
    ...resolved.map((entry) => entry.title),
    ...resolved.map((entry) => entry.target),
  ]);
  // The halves of the concatenation line up with `items`; a spread argument
  // gives `useAsyncValue` no tuple to infer from, so each is named back to the
  // type its own resolver produced.
  const titles = settled.slice(0, items.length) as string[];
  const targets = settled.slice(items.length) as (ResolvedHrefTarget | null)[];

  const children = useWithBlock(props);
  const selectedTab = currentTriggerKey(keys, targets, frameId);

  return {
    '@element/tabs': {
      tabs: items.map((_, index) => {
        const trigger: ElementTabsTrigger = { key: keys[index], title: titles[index] };
        // A target that resolved empty leaves the trigger with nowhere to go;
        // the component renders it inert rather than as a dead anchor.
        const to = targets[index];
        if (to) {
          trigger.to = to;
        }
        return trigger;
      }),
      // No setter: a navigating strip writes nothing, it follows a link.
      ...(selectedTab === undefined ? {} : { selectedTab }),
      // The child is keyed by the slot rather than by a tab, since it is the
      // one child and never swaps.
      children: children ? { [TABS_SLOT_KEY]: children } : {},
    },
  };
}

/**
 * Sections arm: a strip over the sections of the page this block is rendered
 * in, with the outlet they render into beneath it.
 *
 * The page is the runtime's document, so each key takes its title from the
 * `routes.children` entry it names and its URL from that page's frame id.
 * A key the page does not declare leaves its trigger inert; `validatePageSections`
 * reports it offline.
 *
 * The current trigger is the section being shown, which covers a page at its
 * own URL too: `routes.default` resolves in place, so the route being rendered
 * there is the section filling the outlet rather than the page.
 */
function reduceChildren(keys: string[]): ElementTabs {
  const { frameId, pageFrameId } = useRenderedRoute();
  const runtime = useFrameRuntime();
  const declared = routesOf(runtime.frame.document)?.children;

  const tabs = useMemo(
    () =>
      keys.map((key): ElementTabsTrigger => {
        const section = declared?.[key];
        if (section === undefined || pageFrameId === undefined) {
          return { key, title: key };
        }
        // A section key admits no `/`, so appending it to an encoded instance
        // id keeps that id encoded — the same join the store's descent makes.
        return {
          key,
          title: section.title,
          to: { frame_id: `${pageFrameId}/${key}` },
        };
      }),
    [keys, declared, pageFrameId],
  );

  const selectedTab = currentTriggerKey(
    keys,
    tabs.map((tab) => tab.to ?? null),
    frameId,
  );

  return {
    '@element/tabs': {
      tabs,
      ...(selectedTab === undefined ? {} : { selectedTab }),
      // The outlet is the strip's own child, so a page declares its sections
      // once and puts one block on the page.
      children: { [TABS_SLOT_KEY]: { '@block/outlet': {} } },
    },
  };
}
