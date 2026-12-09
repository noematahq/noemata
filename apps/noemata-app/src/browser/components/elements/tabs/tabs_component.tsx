import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementTabs } from '@noemata/frames/shared/blocks/nodes/blocks/tabs/tabs_element.ts';
import { useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';
import { linkHref } from '../link/use_link_anchor.ts';
import { TabStrip } from './tab_strip.tsx';

/**
 * `@element/tabs` — a row of triggers over the content under them.
 *
 * Both authored arms arrive here already resolved: which trigger is current is
 * decided in the reducer, against the frame being rendered rather than the URL.
 * A trigger carrying a `to` renders as a real anchor, so middle-click and
 * modifier-click keep their browser behaviour and in-app clicks go through the
 * global link interceptor; one without is driven by `setSelectedTab`.
 */
export const TabsComponent: ComponentElement<ElementTabs> = (props) => {
  const navigating = props.tabs.some((tab) => tab.to !== undefined);
  const ambient = useAmbientSearch();

  const items = props.tabs.map((tab) => ({
    key: tab.key,
    title: tab.title,
    href: tab.to === undefined ? undefined : linkHref(tab.to, ambient),
    // An in-page trigger is inert when the selection is read-only; a navigating
    // one when its target resolved empty, leaving nowhere to go.
    disabled: navigating ? tab.to === undefined : props.setSelectedTab === undefined,
  }));

  return (
    <TabStrip items={items} current={props.selectedTab ?? ''} onSelect={props.setSelectedTab}>
      {/* At most one entry — the selected tab's content, or the navigating
          arm's slot. The key is for node identity, not for the component. */}
      {Object.values(props.children)[0] ?? null}
    </TabStrip>
  );
};
