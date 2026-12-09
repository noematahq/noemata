// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { TopBarProvider } from './top_bar_provider.tsx';
import { TopBarRenderer } from './top_bar_renderer.tsx';
import { TopBarScope } from './top_bar_scope.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * happy-dom reports zero for layout widths. These stubs provide the trail's
 * natural width and its container width for the renderer's comparison.
 */
function stubWidths(widths: { trail: number; room: number }): void {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(widths.trail);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(widths.room);
}

/** Renders one crumb or the trail Frames > Hosts > Detections. */
async function renderTrail(depth: 1 | 3): Promise<void> {
  render(
    <ChakraProvider value={defaultSystem}>
      <TopBarProvider>
        <TopBarScope label="Frames" href="/@frames">
          {depth === 1 ? (
            <TopBarRenderer />
          ) : (
            <TopBarScope label="Hosts" href="/@frames/hosts">
              <TopBarScope label="Detections">
                <TopBarRenderer />
              </TopBarScope>
            </TopBarScope>
          )}
        </TopBarScope>
      </TopBarProvider>
    </ChakraProvider>,
  );
  // Wait for the current crumb to render after the registration effects run.
  await screen.findAllByText(depth === 1 ? 'Frames' : 'Detections');
}

/**
 * Returns the trail's ancestor links and whether its overflow menu is visible.
 */
function visibleTrail() {
  return {
    links: [...document.querySelectorAll('a[href]')].map((link) => link.textContent),
    menu: screen.queryByRole('button', { name: 'Show ancestor pages' }) !== null,
  };
}

describe('TopBarRenderer', () => {
  it('shows every crumb when the trail fits', async () => {
    stubWidths({ trail: 300, room: 600 });
    await renderTrail(3);

    expect(visibleTrail()).toEqual({ links: ['Frames', 'Hosts'], menu: false });
  });

  it('collapses the ancestors into a menu when the trail is wider than its room', async () => {
    stubWidths({ trail: 900, room: 600 });
    await renderTrail(3);

    expect(visibleTrail()).toEqual({ links: [], menu: true });
  });

  it('shows no overflow menu for a single crumb', async () => {
    stubWidths({ trail: 900, room: 600 });
    await renderTrail(1);

    expect(visibleTrail()).toEqual({ links: [], menu: false });
  });

  it('hides the measuring copy from assistive technology', async () => {
    stubWidths({ trail: 300, room: 600 });
    await renderTrail(3);

    // The visible trail and the measuring copy each contain the label.
    const copies = screen.getAllByText('Detections');
    expect(copies.map((copy) => copy.closest('[aria-hidden="true"]') !== null).sort()).toEqual([
      false,
      true,
    ]);
  });
});
