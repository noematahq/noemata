import { Tabs } from '@chakra-ui/react';
import type { ReactNode } from 'react';

export interface TabStripItem {
  key: string;
  title: string;
  /** Rendered as an anchor when set, and as a plain trigger otherwise. */
  href?: string;
  /** Inert trigger — nothing to select, or nowhere to navigate to. */
  disabled?: boolean;
}

/**
 * The shared look of both tab strips: a row of triggers over the content.
 *
 * It holds no selection of its own — `current` is decided by the caller, from
 * the element's own state or from the live route.
 */
export function TabStrip(props: {
  items: TabStripItem[];
  /** Key of the current trigger, or `''` when none is. */
  current: string;
  onSelect?: (key: string) => void;
  children: ReactNode;
}) {
  const { items, current, onSelect } = props;
  return (
    <Tabs.Root
      value={current}
      onValueChange={onSelect ? (details) => onSelect(details.value) : undefined}
      // Zag's default `navigate` re-dispatches a click on the newly selected
      // trigger whenever it is an anchor, so every route change into a section
      // would load the document over the client-side navigation that got there.
      // Nothing replaces it: the machine's own `onClick` does not
      // `preventDefault` and its key map has no Enter, so an anchor's native
      // activation reaches the app's link interceptor either way. Routing here
      // instead would navigate twice, since `current` only changes once the
      // route already has.
      navigate={null}
    >
      <Tabs.List>
        {items.map((item) =>
          item.href === undefined ? (
            <Tabs.Trigger key={item.key} value={item.key} disabled={item.disabled}>
              {item.title}
            </Tabs.Trigger>
          ) : (
            <Tabs.Trigger key={item.key} value={item.key} asChild>
              <a href={item.href} aria-current={item.key === current ? 'page' : undefined}>
                {item.title}
              </a>
            </Tabs.Trigger>
          ),
        )}
      </Tabs.List>
      {/* Keyed to the strip's own value, so the content renders even when no
          trigger is current. */}
      <Tabs.Content value={current}>{props.children}</Tabs.Content>
    </Tabs.Root>
  );
}
