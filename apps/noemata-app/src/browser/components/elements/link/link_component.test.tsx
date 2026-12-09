// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { StoryRouter } from '../testing/story_router.tsx';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { peekClickHandler } from '../util/stretched_link.ts';
import { LinkAnchorContext, type LinkAnchorProps } from './link_anchor_context.tsx';
import { LinkComponent } from './link_component.tsx';

afterEach(() => {
  cleanup();
});

function renderLink(
  display: 'inline' | 'button',
  wrap: (link: ReactNode) => ReactNode,
  icon = true,
) {
  return render(
    <ChakraProvider value={defaultSystem}>
      <StoryRouter pathname="/@frames/services">
        {wrap(
          <LinkComponent
            to={{ url: 'https://example.com' }}
            display={display}
            size="sm"
            icon={icon}
            variant="secondary"
            current={false}
          >
            Docs
          </LinkComponent>,
        )}
      </StoryRouter>
    </ChakraProvider>,
  );
}

const attributes = (anchor: HTMLElement) => ({
  href: anchor.getAttribute('href'),
  tabindex: anchor.getAttribute('tabindex'),
  hasPopup: anchor.getAttribute('aria-haspopup'),
});

describe('LinkComponent', () => {
  it.each(['inline', 'button'] as const)(
    'puts the host anchor props on the %s anchor',
    async (display) => {
      let received: HTMLAnchorElement | null = null;
      const anchorProps: LinkAnchorProps = {
        tabIndex: -1,
        'aria-haspopup': 'dialog',
        ref: (anchor) => {
          received = anchor;
        },
      };
      const { findByRole } = renderLink(display, (link) => (
        <LinkAnchorContext.Provider value={anchorProps}>{link}</LinkAnchorContext.Provider>
      ));

      const anchor = await findByRole('link', { name: 'Docs' });
      expect(attributes(anchor)).toEqual({
        href: 'https://example.com',
        tabindex: '-1',
        hasPopup: 'dialog',
      });
      expect(received).toBe(anchor);
    },
  );

  it('renders a plain anchor without a host', async () => {
    const { findByRole } = renderLink('inline', (link) => link);
    expect(attributes(await findByRole('link', { name: 'Docs' }))).toEqual({
      href: 'https://example.com',
      tabindex: null,
      hasPopup: null,
    });
  });

  it.each(['inline', 'button'] as const)(
    'renders a plain %s anchor without an icon inside an overlay host',
    async (display) => {
      const { findByRole } = renderLink(display, (link) => (
        <LinkAnchorContext.Provider value={{ appearance: 'overlay' }}>
          {link}
        </LinkAnchorContext.Provider>
      ));

      const anchor = await findByRole('link', { name: 'Docs' });
      expect({ className: anchor.className, icons: anchor.querySelectorAll('svg').length }).toEqual(
        {
          className: '',
          icons: 0,
        },
      );
    },
  );

  it.each(['inline', 'button'] as const)(
    'renders a %s link inside a text host as a styled anchor without an icon',
    async (display) => {
      const { findByRole } = renderLink(display, (link) => (
        <LinkAnchorContext.Provider value={{ appearance: 'text' }}>
          {link}
        </LinkAnchorContext.Provider>
      ));

      const anchor = await findByRole('link', { name: 'Docs' });
      expect({
        styled: anchor.className !== '',
        button: anchor.closest('button') !== null,
        icons: anchor.querySelectorAll('svg').length,
      }).toEqual({ styled: true, button: false, icons: 0 });
    },
  );

  it('ends an inline link with the external-link icon for an external URL', async () => {
    const { findByRole } = renderLink('inline', (link) => link);
    const anchor = await findByRole('link', { name: 'Docs' });
    expect(anchor.querySelectorAll('svg').length).toBe(1);
  });

  it('leaves out the trailing icon when icon is false', async () => {
    const { findByRole } = renderLink('inline', (link) => link, false);
    const anchor = await findByRole('link', { name: 'Docs' });
    expect(anchor.querySelectorAll('svg').length).toBe(0);
  });

  it('links a file target to the file link URL', async () => {
    const fileLink = (to: ResolvedLinkTarget, text: string) => (
      <LinkComponent to={to} display="inline" size="sm" icon variant="secondary" current={false}>
        {text}
      </LinkComponent>
    );
    const { findByRole } = render(
      <ChakraProvider value={defaultSystem}>
        <StoryRouter pathname="/@frames/services">
          {fileLink({ file: { path: '@frames/a.frame.json', entry: null } }, 'Frame')}
          {fileLink({ file: { path: '@frames/b.workflows.json', entry: 'errors' } }, 'Rule')}
        </StoryRouter>
      </ChakraProvider>,
    );
    const frame = await findByRole('link', { name: 'Frame' });
    const rule = await findByRole('link', { name: 'Rule' });

    expect([frame, rule].map((anchor) => anchor.getAttribute('href'))).toEqual([
      '/workspace?file=%40frames%2Fa.frame.json',
      '/workspace?file=%40frames%2Fb.workflows.json&entry=errors',
    ]);
    expect(frame.querySelectorAll('svg').length).toBe(1);
  });

  it('lets a peek host claim a plain click on a file anchor', async () => {
    let activations = 0;
    const { findByRole } = render(
      <ChakraProvider value={defaultSystem}>
        <StoryRouter pathname="/@frames/services">
          <div onClick={peekClickHandler(() => (activations += 1))}>
            <LinkOverlay>
              <LinkComponent
                to={{ file: { path: '@frames/a.frame.json', entry: null } }}
                display="inline"
                size="sm"
                icon
                variant="secondary"
                current={false}
              >
                Row
              </LinkComponent>
            </LinkOverlay>
          </div>
        </StoryRouter>
      </ChakraProvider>,
    );
    const anchor = await findByRole('link', { name: 'Row' });
    // Prevents navigation as the route interceptor does. The listener is
    // removed after the test, because test files share the document.
    const cancelled: boolean[] = [];
    const listening = new AbortController();
    document.addEventListener(
      'click',
      (event) => {
        cancelled.push(event.defaultPrevented);
        event.preventDefault();
      },
      { signal: listening.signal },
    );
    try {
      fireEvent.click(anchor);
      fireEvent.click(anchor, { metaKey: true });
    } finally {
      listening.abort();
    }

    expect({ activations, cancelled }).toEqual({ activations: 1, cancelled: [true, false] });
  });
});
