// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { StoryRouter } from '../../elements/testing/story_router.tsx';
import { ParamBranch } from './param_branch.tsx';
import { useRouteFrames, type RouteFramesState } from './use_route_frames.ts';

vi.mock('./use_route_frames.ts', () => ({ useRouteFrames: vi.fn() }));
afterEach(cleanup);

async function renderBranch(state: RouteFramesState, currentValue?: string) {
  vi.mocked(useRouteFrames).mockReturnValue(state);
  render(
    <ChakraProvider value={defaultSystem}>
      <StoryRouter pathname="/@frames/services">
        <ParamBranch
          param={{
            name: 'Service',
            node: {
              id: 'services/{Service}',
              sourceId: 'services/{Service}',
              segment: '{Service}',
              kind: 'frame',
              children: [],
            },
          }}
          depth={0}
          params={{}}
          currentValue={currentValue}
          iconOf={() => undefined}
          isNavigable={() => false}
          openId={undefined}
          childrenOf={() => []}
          renderSubtree={() => null}
        />
      </StoryRouter>
    </ChakraProvider>,
  );
  await screen.findByRole('button', { name: 'Expand {Service}' });
}

describe('ParamBranch empty state', () => {
  it('shows the empty state only while a settled empty branch is expanded', async () => {
    await renderBranch({ instances: [], loading: false, failed: false });
    expect(screen.queryByText('No instances found')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand {Service}' }));
    expect(screen.queryByText('No instances found')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse {Service}' }));
    expect(screen.queryByText('No instances found')).toBeNull();
  });

  it.each([
    { loading: true, failed: false, label: 'Loading…' },
    { loading: false, failed: true, label: 'Could not load' },
  ])('preserves the $label state', async ({ loading, failed, label }) => {
    await renderBranch({ instances: [], loading, failed });
    fireEvent.click(screen.getByRole('button', { name: 'Expand {Service}' }));
    expect(screen.queryByText(label)).not.toBeNull();
    expect(screen.queryByText('No instances found')).toBeNull();
  });

  it.each([true, false])(
    'keeps a visible instance instead of an empty state (current: %s)',
    async (current) => {
      await renderBranch(
        { instances: current ? [] : [{ Service: 'cart' }], loading: false, failed: false },
        current ? 'cart' : undefined,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Expand {Service}' }));
      expect(screen.queryByText('cart')).not.toBeNull();
      expect(screen.queryByText('No instances found')).toBeNull();
    },
  );
});
