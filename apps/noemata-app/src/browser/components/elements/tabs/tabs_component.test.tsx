// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ElementTabsTrigger } from '@noemata/frames/shared/blocks/nodes/blocks/tabs/tabs_element.ts';
import { StoryRouter } from '../testing/story_router.tsx';
import { TabsComponent } from './tabs_component.tsx';

afterEach(() => {
  cleanup();
});

/** The rendered strip as plain data, so a whole render compares in one diff. */
function serializeStrip() {
  return screen.getAllByRole('tab').map((trigger) => ({
    title: trigger.textContent,
    tag: trigger.tagName,
    href: trigger.getAttribute('href'),
    current: trigger.getAttribute('aria-current'),
    disabled: trigger.hasAttribute('data-disabled'),
  }));
}

const NAV_TABS: ElementTabsTrigger[] = [
  { key: '0', title: 'Overview', to: { frame_id: 'ops' } },
  { key: '1', title: 'CPU', to: { frame_id: 'ops/cpu' } },
];

async function renderStrip(node: React.ReactElement) {
  render(
    <StoryRouter pathname="/">
      <ChakraProvider value={system}>{node}</ChakraProvider>
    </StoryRouter>,
  );
  await screen.findAllByRole('tab');
}

describe('TabsComponent — navigating triggers', () => {
  it('renders every trigger as a real anchor and marks the current one', async () => {
    // The reducer already decided which is current, against the frame being
    // rendered — the component needs no router of its own.
    await renderStrip(
      <TabsComponent tabs={NAV_TABS} selectedTab="1">
        {{ slot: <p>slot body</p> }}
      </TabsComponent>,
    );

    expect(serializeStrip()).toEqual([
      {
        title: 'Overview',
        tag: 'A',
        href: '/@frames/ops',
        current: null,
        disabled: false,
      },
      {
        title: 'CPU',
        tag: 'A',
        href: '/@frames/ops/cpu',
        current: 'page',
        disabled: false,
      },
    ]);
    expect(screen.getByText('slot body')).toBeTruthy();
  });

  it('renders the slot even when no trigger is current', async () => {
    await renderStrip(<TabsComponent tabs={NAV_TABS}>{{ slot: <p>slot body</p> }}</TabsComponent>);

    expect(serializeStrip().map((trigger) => trigger.current)).toEqual([null, null]);
    expect(screen.getByText('slot body')).toBeTruthy();
  });

  it('leaves a trigger with no target inert rather than a dead anchor', async () => {
    await renderStrip(
      <TabsComponent tabs={[NAV_TABS[0]!, { key: '1', title: 'Service' }]} selectedTab="0">
        {{ slot: <p>slot body</p> }}
      </TabsComponent>,
    );

    expect(serializeStrip()[1]).toEqual({
      title: 'Service',
      tag: 'BUTTON',
      href: null,
      current: null,
      disabled: true,
    });
  });

  it('synthesizes no click when the route moves the mark', async () => {
    // Zag's tabs machine watches its value and, by default, re-dispatches a
    // click on the newly selected anchor. That click neither bubbles nor is
    // cancelable, so the app's link interceptor can neither see it nor stop it,
    // and the browser loads the document over the client-side navigation that
    // moved the mark in the first place. `Tabs.Root` is given `navigate={null}`
    // so nothing is re-dispatched.
    const strip = (current: string) => (
      <StoryRouter pathname="/">
        <ChakraProvider value={system}>
          <TabsComponent tabs={NAV_TABS} selectedTab={current}>
            {{ slot: <p>slot body</p> }}
          </TabsComponent>
        </ChakraProvider>
      </StoryRouter>
    );
    const { rerender } = render(strip('0'));
    await screen.findAllByRole('tab');

    const clicked: string[] = [];
    for (const trigger of screen.getAllByRole('tab')) {
      trigger.addEventListener('click', () => clicked.push(trigger.textContent ?? ''));
    }

    rerender(strip('1'));
    await screen.findAllByRole('tab');
    // `clickIfLink` queues a microtask; a macrotask turn drains it.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clicked).toEqual([]);
  });

  it('links to a URL target too', async () => {
    await renderStrip(
      <TabsComponent
        tabs={[{ key: '0', title: 'Docs', to: { url: 'https://example.com' } }]}
        selectedTab="0"
      >
        {{ slot: <p>slot body</p> }}
      </TabsComponent>,
    );

    expect(serializeStrip()[0]).toMatchObject({ tag: 'A', href: 'https://example.com' });
  });
});

describe('TabsComponent — in-page triggers', () => {
  it('renders plain triggers and the selected content', async () => {
    await renderStrip(
      <TabsComponent
        tabs={[
          { key: 'a', title: 'Tab A' },
          { key: 'b', title: 'Tab B' },
        ]}
        selectedTab="b"
        setSelectedTab={() => {}}
      >
        {{ b: <p>content b</p> }}
      </TabsComponent>,
    );

    expect(serializeStrip()).toEqual([
      { title: 'Tab A', tag: 'BUTTON', href: null, current: null, disabled: false },
      { title: 'Tab B', tag: 'BUTTON', href: null, current: null, disabled: false },
    ]);
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Tab B');
    expect(screen.getByText('content b')).toBeTruthy();
  });

  it('disables the triggers when the selection is read-only', async () => {
    await renderStrip(
      <TabsComponent tabs={[{ key: 'a', title: 'Tab A' }]} selectedTab="a">
        {{ a: <p>content a</p> }}
      </TabsComponent>,
    );

    expect(serializeStrip()[0]!.disabled).toBe(true);
  });
});
