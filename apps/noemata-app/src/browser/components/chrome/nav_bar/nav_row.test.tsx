// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { StoryRouter } from '../../elements/testing/story_router.tsx';
import { NavRow, type NavRowProps } from './nav_row.tsx';

afterEach(() => {
  cleanup();
});

async function renderRow(props: NavRowProps, pathname: string): Promise<HTMLAnchorElement | null> {
  render(
    <ChakraProvider value={defaultSystem}>
      <StoryRouter pathname={pathname}>
        <NavRow {...props} />
      </StoryRouter>
    </ChakraProvider>,
  );
  await screen.findByText(props.label);
  return document.querySelector('a');
}

const AMBIENT = { from: 'now-15m', to: 'now' };

describe('NavRow', () => {
  it('marks the row whose target is the current page', async () => {
    // The regression this guards: path and query have to reach the router
    // separately. Joined into `to`, the query lands in the pathname and the row
    // can never match its own route.
    const anchor = await renderRow(
      { label: 'Checkout', target: { to: '/@frames/service/checkout', search: AMBIENT } },
      '/@frames/service/checkout?from=now-15m&to=now',
    );

    expect(anchor?.getAttribute('href')).toBe('/@frames/service/checkout?from=now-15m&to=now');
    expect(anchor?.getAttribute('aria-current')).toBe('page');
  });

  it('stays marked when the window has been panned away from the target', async () => {
    // Only the path is compared, so the row survives a timerange the target
    // does not spell.
    const anchor = await renderRow(
      { label: 'Checkout', target: { to: '/@frames/service/checkout', search: AMBIENT } },
      '/@frames/service/checkout?from=now-7d&to=now&tab=logs',
    );

    expect(anchor?.getAttribute('aria-current')).toBe('page');
  });

  it('leaves an ancestor of the current page unmarked', async () => {
    // The router marks ancestors by default, which in a tree would have every
    // row on the way down claim to be the page.
    const anchor = await renderRow(
      { label: 'Checkout', target: { to: '/@frames/service/checkout', search: AMBIENT } },
      '/@frames/service/checkout/logs?from=now-15m&to=now',
    );

    expect(anchor?.getAttribute('aria-current')).toBe(null);
  });

  it('leaves a sibling of the current page unmarked', async () => {
    const anchor = await renderRow(
      { label: 'Payment', target: { to: '/@frames/service/payment', search: AMBIENT } },
      '/@frames/service/checkout?from=now-15m&to=now',
    );

    expect(anchor?.getAttribute('aria-current')).toBe(null);
  });

  it('renders a row with nowhere to go as a button, never marked', async () => {
    await renderRow({ label: 'Services', onClick: () => {} }, '/@frames/services');

    expect(document.querySelector('a')).toBe(null);
    expect(document.querySelector('button')).not.toBe(null);
    expect(document.querySelector('[aria-current]')).toBe(null);
  });
});
