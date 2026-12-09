// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { TopBar } from './top_bar.tsx';
import { TopBarDebug } from './top_bar_debug.tsx';
import { TopBarInspect } from './top_bar_inspect.tsx';
import { TopBarProvider } from './top_bar_provider.tsx';
import { TopBarScope } from './top_bar_scope.tsx';

const debugPanel = vi.hoisted(() => ({ isOpen: false }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => {} }));
vi.mock('../../command/use_command_context.ts', () => ({
  useCommandContext: () => ({ open: () => {} }),
}));
vi.mock('../../side_panel/use_side_panel_context.ts', async () => {
  const mock = await import('../../side_panel/__mocks__/use_side_panel_context.ts');
  return {
    useSidePanelContext: () => {
      const context = mock.useSidePanelContext();
      return { ...context, debug: { ...context.debug, isOpen: debugPanel.isOpen } };
    },
  };
});

afterEach(() => {
  cleanup();
  debugPanel.isOpen = false;
});

/** Renders the top bar inside one scope with the given registrations. */
function renderTopBar(registrations: ReactNode): void {
  render(
    <ChakraProvider value={defaultSystem}>
      <TopBarProvider>
        <TopBarScope label="My Frame">
          {registrations}
          <TopBar />
        </TopBarScope>
      </TopBarProvider>
    </ChakraProvider>,
  );
}

/** Reads the state of the Inspect and Debug buttons. */
function serializeControls() {
  const inspect = screen.getByRole('button', { name: /inspect/i });
  const debug = screen.getByRole('button', { name: 'Toggle debug panel' });
  return {
    inspect: {
      disabled: inspect.hasAttribute('disabled'),
      label: inspect.getAttribute('aria-label'),
    },
    debug: { disabled: debug.hasAttribute('disabled') },
    loading: screen.queryByRole('status') !== null,
  };
}

describe('TopBar page controls', () => {
  it('renders Inspect and Debug disabled without registrations', () => {
    renderTopBar(null);
    expect(serializeControls()).toEqual({
      inspect: { disabled: true, label: 'Inspect blocks' },
      debug: { disabled: true },
      loading: false,
    });
  });

  it('enables Inspect and Debug with the registered state', () => {
    renderTopBar(
      <>
        <TopBarInspect active={true} onToggle={() => {}} />
        <TopBarDebug loading={true} />
      </>,
    );
    expect(serializeControls()).toEqual({
      inspect: { disabled: false, label: 'Exit inspect mode' },
      debug: { disabled: false },
      loading: true,
    });
  });

  it('keeps Debug enabled without a registration while the debug panel is open', () => {
    debugPanel.isOpen = true;
    renderTopBar(null);
    expect(serializeControls().debug).toEqual({ disabled: false });
  });
});
