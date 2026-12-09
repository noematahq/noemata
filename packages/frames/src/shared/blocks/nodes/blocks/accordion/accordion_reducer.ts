import { combineLatest, of, type Observable } from 'rxjs';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleBoolean } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type {
  BlockTextInput,
  ResolvedTextInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type {
  ElementAccordion,
  ElementAccordionItemChildren,
} from '@noemata/frames/shared/blocks/nodes/blocks/accordion/accordion_element.ts';
import type {
  BlockAccordionProps,
  BlockAccordionItem,
  BlockAccordionItemEntry,
} from '@noemata/frames-schema/blocks/nodes/blocks/accordion/accordion_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useMemoArray } from '../../../runtime/hooks/use_memo_array.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { useState } from '../../../runtime/hooks/use_state.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { textBlockWithDefaults, type TextDefaults } from '../text/text_defaults.ts';

/** Normalized item: uniform shape regardless of array/record input. */
type NormalizedItem = {
  key: string;
  title: BlockTextInput;
  aside: Block | undefined;
  open: ExpressibleBoolean | undefined;
  child: Block | null;
};

/** An item's resolved title and authored open state. */
type ResolvedItem = { title: ResolvedTextInput; open: boolean | undefined };

/** Text style of a title, matching the trigger's `sm` text style. */
const TITLE_STYLE: TextDefaults = { size: 'sm' };

/**
 * A viewer's toggle of an item, and the item's revision when it was made. The
 * revision counts changes to the item's authored open state.
 */
type OpenOverride = { open: boolean; revision: number };

/** Authored open states by item key, and how often each one changed. */
type AuthoredRevisions = { authored: Map<string, boolean>; revisions: Map<string, number> };

/**
 * Reducer for `@block/accordion`.
 *
 * 1. Normalizes array/record input into a uniform item list (array keys
 *    default to the index).
 * 2. Resolves each item's expressible title and `open` by compiling them into
 *    one Observable per item (`useMemoArray` keeps the per-item stream stable)
 *    and merging the items with `combineLatest`.
 * 3. Derives the expanded keys from each item's authored `open` (default: every
 *    item, or the first in single mode). A viewer's toggle is kept as an
 *    override until the item's authored open state next changes.
 * 4. Produces `@element/accordion` with every item's title, aside, and content
 *    keyed by item key (all panels rendered; Chakra controls visibility).
 */
export default createBlockToElementReducer<BlockAccordionProps, ElementAccordion>((props) => {
  const normalized = useMemo(() => normalizeItems(props.items), [props.items]);

  const itemStreams = useMemoArray(
    normalized,
    (item): Observable<ResolvedItem> => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      return combineLatest({
        title: isExpression(item.title)
          ? compile<ResolvedTextInput>(item.title, compilationContext)
          : of(item.title),
        open: isExpression(item.open)
          ? compile<boolean>(item.open, compilationContext)
          : of(item.open),
      });
    },
    [],
  );

  const resolved$ = useMemo(
    () => (itemStreams.length ? combineLatest(itemStreams) : of<ResolvedItem[]>([])),
    [itemStreams],
  );
  const resolved = useAsyncValue(useObservable(resolved$));

  const multiple = props.multiple ?? true;

  const authored = useMemo(
    () =>
      new Map(
        normalized.map((item, index) => [
          item.key,
          resolved[index]!.open ?? (multiple || index === 0),
        ]),
      ),
    [normalized, resolved, multiple],
  );

  const previous = useRef<AuthoredRevisions>({ authored: new Map(), revisions: new Map() });
  const revisions = useMemo(() => {
    const next = new Map<string, number>();
    for (const [key, open] of authored) {
      const revision = previous.current.revisions.get(key) ?? 0;
      const changed =
        previous.current.authored.has(key) && previous.current.authored.get(key) !== open;
      next.set(key, changed ? revision + 1 : revision);
    }
    previous.current = { authored, revisions: next };
    return next;
  }, [authored, previous]);

  const [overrides, setOverrides] = useState<Record<string, OpenOverride>>({});

  const value = useMemo(() => {
    const open = [...authored]
      .filter(([key, authoredOpen]) => {
        const override = overrides[key];
        return override !== undefined && override.revision === revisions.get(key)
          ? override.open
          : authoredOpen;
      })
      .map(([key]) => key);
    return multiple ? open : open.slice(0, 1);
  }, [authored, revisions, overrides, multiple]);

  const setValue = useMemo(
    () => (next: string[]) => {
      const expanded = new Set(next);
      const result: Record<string, OpenOverride> = {};
      for (const [key, authoredOpen] of authored) {
        const open = expanded.has(key);
        if (open !== authoredOpen) {
          result[key] = { open, revision: revisions.get(key)! };
        }
      }
      setOverrides(result);
    },
    [authored, revisions, setOverrides],
  );

  const items = useMemo(() => normalized.map((item) => ({ key: item.key })), [normalized]);

  const children = useMemo(
    () =>
      Object.fromEntries(
        normalized.map((item, index): [string, ElementAccordionItemChildren] => [
          item.key,
          {
            title: textBlockWithDefaults(resolved[index]!.title, TITLE_STYLE),
            ...(item.aside !== undefined && { aside: item.aside }),
            ...(item.child !== null && { body: item.child }),
          },
        ]),
      ),
    [normalized, resolved],
  );

  return {
    '@element/accordion': {
      value,
      setValue,
      multiple,
      items,
      children,
    },
  };
});

function normalizeItems(
  items: BlockAccordionItem[] | Record<string, BlockAccordionItemEntry>,
): NormalizedItem[] {
  const entries: [string, BlockAccordionItemEntry][] = Array.isArray(items)
    ? items.map(({ key, ...item }, index) => [key ?? String(index), item])
    : Object.entries(items);
  return entries.map(([key, { title, aside, open, ...rest }]) => {
    const entry = extractWithBlock(rest);
    // Cast needed: TS can't correlate variant type+value through computed properties.
    return {
      key,
      title,
      aside,
      open,
      child: entry ? ({ [entry.type]: entry.value } as Block) : null,
    };
  });
}
