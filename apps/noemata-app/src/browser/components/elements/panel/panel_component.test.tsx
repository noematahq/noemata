// @vitest-environment happy-dom
import { useContext, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementPanelInput } from '@noemata/frames/shared/blocks/nodes/blocks/panel/panel_element.ts';
import { ElevatedSurfaceContext } from '../elevated_surface_context.tsx';
import { TintedSurfaceContext } from '../tinted_surface.ts';
import { StoryRouter } from '../testing/story_router.tsx';
import { PanelComponent } from './panel_component.tsx';

afterEach(() => {
  cleanup();
});

function panelProps(
  overrides: Partial<ComponentProps<ElementPanelInput>['children']> = {},
): ComponentProps<ElementPanelInput> {
  return {
    chrome: true,
    padding: 'lg',
    gap: 'md',
    overflow: 'scroll',
    children: {
      title: <span>Panel title</span>,
      body: <span>Panel body</span>,
      ...overrides,
    },
  };
}

function renderPanel({
  elevated = false,
  aside,
  description,
  elevatedPadding,
  overflow,
}: {
  overflow?: ElementPanelInput['overflow'];
  elevated?: boolean;
  aside?: ReactNode;
  description?: ReactNode;
  elevatedPadding?: ElementPanelInput['elevatedPadding'];
} = {}) {
  const panel = (
    <ChakraProvider value={system}>
      <PanelComponent
        {...panelProps({
          ...(aside !== undefined && { aside }),
          ...(description !== undefined && { description }),
        })}
        {...(elevatedPadding !== undefined && { elevatedPadding })}
        {...(overflow !== undefined && { overflow })}
      />
    </ChakraProvider>
  );
  const { container } = render(
    elevated ? (
      <ElevatedSurfaceContext.Provider value={true}>{panel}</ElevatedSurfaceContext.Provider>
    ) : (
      panel
    ),
  );
  const root = container.querySelector('.chakra-card__root');
  if (!root) {
    throw new Error('card root not rendered');
  }
  return root;
}

/** The header's first child — the group holding the title and its affordance. */
function titleGroupOf(root: Element): Element {
  const group = root.querySelector('.chakra-card__header')?.firstElementChild;
  if (!group) {
    throw new Error('title group not rendered in the header');
  }
  return group;
}

/**
 * The emotion rules targeting this element's hashed classes. The card variant
 * only manifests as generated CSS, so assertions go through the stylesheet.
 */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

describe('PanelComponent', () => {
  it('scrolls the body by default and clips it under a fade with overflow: fade', () => {
    const bodyCss = (root: Element) => stylesFor(root.querySelector('.chakra-card__body > div')!);
    const scrolling = bodyCss(renderPanel());
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100);
    const fading = bodyCss(renderPanel({ overflow: 'fade' }));
    vi.restoreAllMocks();

    expect(scrolling).toContain('overflow-y:auto');
    expect(scrolling).not.toContain('mask-image');
    expect(fading).toContain('overflow-y:hidden');
    expect(fading).toContain('mask-image:linear-gradient');
  });

  it('renders outline card chrome (panel background + border) at top level', () => {
    const css = stylesFor(renderPanel());

    expect(css).toContain('var(--chakra-colors-bg-panel)');
    expect(css).toContain('border-width');
  });

  it('drops the card background and border on an elevated surface', () => {
    const css = stylesFor(renderPanel({ elevated: true }));

    // Guard against a vacuous pass: the panel's own styles are still there.
    expect(css).toContain('var(--chakra-spacing-lg)');
    expect(css).not.toContain('var(--chakra-colors-bg-panel)');
    expect(css).not.toContain('border-width');
  });

  it('insets with `elevatedPadding` on an elevated surface and `padding` elsewhere', () => {
    expect(stylesFor(renderPanel({ elevated: true, elevatedPadding: 'none' }))).toContain(
      'padding:var(--chakra-spacing-none)',
    );
    cleanup();
    expect(stylesFor(renderPanel({ elevatedPadding: 'none' }))).toContain(
      'padding:var(--chakra-spacing-lg)',
    );
    cleanup();
    expect(stylesFor(renderPanel({ elevated: true }))).toContain(
      'padding:var(--chakra-spacing-lg)',
    );
  });

  it('keeps the header and body on an elevated surface', () => {
    renderPanel({ elevated: true });

    expect(screen.getByText('Panel title')).toBeDefined();
    expect(screen.getByText('Panel body')).toBeDefined();
  });

  it('flattens a panel nested in another panel, keeping the outer chrome', () => {
    const { container } = render(
      <ChakraProvider value={system}>
        <PanelComponent
          {...panelProps({
            body: <PanelComponent {...panelProps({ title: <span>Inner title</span> })} />,
          })}
        />
      </ChakraProvider>,
    );

    const [outer, inner] = Array.from(container.querySelectorAll('.chakra-card__root'));
    expect(stylesFor(outer)).toContain('var(--chakra-colors-bg-panel)');
    expect(stylesFor(inner)).not.toContain('var(--chakra-colors-bg-panel)');
    expect(screen.getByText('Inner title')).toBeDefined();
  });

  it('renders aside in a trailing header container after the title group', () => {
    const root = renderPanel({ aside: <button>Switch breakdown</button> });

    const header = root.querySelector('.chakra-card__header');
    const container = header?.querySelector('[data-testid="panel-aside"]');
    if (!header || !container) {
      throw new Error('aside container not rendered in the header');
    }
    expect(screen.getByText('Switch breakdown')).toBeDefined();
    // Last header child: the flex-1 title group before it pushes it to the
    // right edge. It may shrink (`min-width: 0`) so a control that opts into
    // shrinking gives space back to the title instead of squeezing it out;
    // controls that don't are floored by their own `min-width: auto`.
    expect(header.lastElementChild).toBe(container);
    const css = stylesFor(container);
    expect(css).toContain('min-width:0');
    expect(css).not.toContain('flex-shrink:0');
    expect(css).toContain('align-items:center');
  });

  it('wraps the title in a link and keeps the description outside it', async () => {
    render(
      <ChakraProvider value={system}>
        <StoryRouter pathname="/@frames/services">
          <PanelComponent
            {...panelProps({ description: <button>About</button> })}
            link={{ url: '/services' }}
          />
        </StoryRouter>
      </ChakraProvider>,
    );

    const anchor = (await screen.findByText('Panel title')).closest('a');
    expect(anchor?.getAttribute('href')).toBe('/services');
    expect(screen.getByText('About').closest('a')).toBeNull();
  });

  it('reserves a floor for the title so a wide aside cannot squeeze it out', () => {
    const root = renderPanel({ aside: <button>Switch</button> });
    expect(stylesFor(titleGroupOf(root))).toContain(
      'min-width:var(--chakra-sizes-panel-title-min)',
    );
  });

  it('reserves nothing when there is no title — an aside-only header has no gutter', () => {
    const { container } = render(
      <ChakraProvider value={system}>
        <PanelComponent {...panelProps({ title: undefined, aside: <button>Switch</button> })} />
      </ChakraProvider>,
    );
    const root = container.querySelector('.chakra-card__root');
    if (!root) {
      throw new Error('card root not rendered');
    }
    expect(stylesFor(titleGroupOf(root))).toContain('min-width:0');
  });

  it('keeps the description affordance next to the title, not next to the aside', () => {
    const root = renderPanel({
      description: <span aria-label="Panel description" />,
      aside: <button>Switch breakdown</button>,
    });

    const header = root.querySelector('.chakra-card__header');
    const titleGroup = header?.firstElementChild;
    const affordance = header?.querySelector('[aria-label="Panel description"]');
    if (!titleGroup || !affordance) {
      throw new Error('title group or description affordance not rendered');
    }
    expect(titleGroup.contains(affordance)).toBe(true);
    expect(titleGroup.lastElementChild).toBe(affordance);
  });

  it('omits the aside container when unauthored', () => {
    const root = renderPanel();

    expect(root.querySelector('[data-testid="panel-aside"]')).toBeNull();
  });

  it('renders the header for aside alone (no title, no description)', () => {
    const props: ComponentProps<ElementPanelInput> = {
      chrome: true,
      padding: 'lg',
      gap: 'md',
      overflow: 'scroll',
      children: { aside: <button>Only aside</button>, body: <span>Body</span> },
    };
    const { container } = render(
      <ChakraProvider value={system}>
        <PanelComponent {...props} />
      </ChakraProvider>,
    );

    const header = container.querySelector('.chakra-card__header');
    expect(header).not.toBeNull();
    expect(header!.querySelector('[data-testid="panel-aside"]')).not.toBeNull();
    expect(screen.getByText('Only aside')).toBeDefined();
  });
});

describe('PanelComponent tinted surface', () => {
  function TintProbe() {
    const tint = useContext(TintedSurfaceContext);
    return <span>{tint === null ? 'untinted' : tint.colorPalette}</span>;
  }

  function renderInTint(props: ComponentProps<ElementPanelInput>, elevated: boolean) {
    render(
      <ChakraProvider value={system}>
        <TintedSurfaceContext.Provider value={{ colorPalette: 'red', fill: 'subtle' }}>
          <ElevatedSurfaceContext.Provider value={elevated}>
            <PanelComponent {...props} />
          </ElevatedSurfaceContext.Provider>
        </TintedSurfaceContext.Provider>
      </ChakraProvider>,
    );
  }

  it('drops a surrounding tint when it paints a card', () => {
    renderInTint(panelProps({ body: <TintProbe /> }), false);
    expect(screen.getByText('untinted')).toBeDefined();
  });

  it('keeps a surrounding tint when it paints no card', () => {
    renderInTint(panelProps({ body: <TintProbe /> }), true);
    expect(screen.getByText('red')).toBeDefined();
  });
});
