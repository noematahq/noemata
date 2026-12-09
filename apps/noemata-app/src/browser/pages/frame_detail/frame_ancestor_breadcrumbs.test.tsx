// @vitest-environment jsdom
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createFrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import type { ResolvedBreadcrumb } from '@noemata/frames/shared/store/frame_store.ts';
import { StoryRouter } from '../../components/elements/testing/story_router.tsx';
import { TopBarProvider } from '../../components/chrome/top_bar/top_bar_provider.tsx';
import { TopBarScope } from '../../components/chrome/top_bar/top_bar_scope.tsx';
import { useStores, useStoreSnapshot } from '../../components/chrome/top_bar/top_bar_hooks.ts';
import { WorkspaceContext } from '../../workspace/workspace_context.ts';
import type { WorkspaceContextValue } from '../../workspace/workspace_types.ts';
import { FrameAncestorBreadcrumbs } from './frame_ancestor_breadcrumbs.tsx';

/**
 * `frameTitles` is the real renderer — it needs nothing but its own cache — and
 * the component reads nothing else off the context, which is what the cast
 * stands for.
 */
const WORKSPACE = { frameTitles: createFrameTitleRenderer() } as unknown as WorkspaceContextValue;

function crumb(frameId: string, title: string): ResolvedBreadcrumb {
  return { frameId, params: {}, title, rendersPage: true };
}

const FRAMES = crumb('index', 'Frames');
const HUB = crumb('@claude_code', 'Claude Code');

let lifecycle = { mounts: 0, unmounts: 0 };

/** Stands for the frame renderer: what a remount would tear down. */
function Content() {
  useEffect(() => {
    lifecycle.mounts += 1;
    return () => {
      lifecycle.unmounts += 1;
    };
  }, []);
  return null;
}

/** Reports the registered trail, so a crumb's depth is observable. */
function Trail() {
  const crumbs = useStoreSnapshot(useStores().crumbs);
  return <span data-testid="trail">{crumbs.map((entry) => entry.label).join(' > ')}</span>;
}

/** The nesting `FrameDetailPage` renders: ancestors, the leaf, then the frame. */
function Page({ breadcrumbs, leaf }: { breadcrumbs: readonly ResolvedBreadcrumb[]; leaf: string }) {
  return (
    <StoryRouter pathname="/">
      <WorkspaceContext.Provider value={WORKSPACE}>
        <TopBarProvider>
          <Trail />
          <FrameAncestorBreadcrumbs breadcrumbs={breadcrumbs}>
            <TopBarScope label={leaf}>
              <Content />
            </TopBarScope>
          </FrameAncestorBreadcrumbs>
        </TopBarProvider>
      </WorkspaceContext.Provider>
    </StoryRouter>
  );
}

describe('FrameAncestorBreadcrumbs', () => {
  beforeEach(() => {
    lifecycle = { mounts: 0, unmounts: 0 };
  });
  afterEach(cleanup);

  it('registers the ancestors above the leaf', async () => {
    render(<Page breadcrumbs={[FRAMES, HUB]} leaf="Usage" />);
    expect((await screen.findByTestId('trail')).textContent).toBe('Frames > Claude Code > Usage');
  });

  it('keeps the frame mounted when a crumb is added or dropped', async () => {
    // A page and its sections differ by one crumb, so every crossing between
    // them changes the trail's length while the frame below stays the same.
    const { rerender } = render(<Page breadcrumbs={[FRAMES]} leaf="Claude Code" />);
    expect((await screen.findByTestId('trail')).textContent).toBe('Frames > Claude Code');
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });

    rerender(<Page breadcrumbs={[FRAMES, HUB]} leaf="Usage" />);
    expect(screen.getByTestId('trail').textContent).toBe('Frames > Claude Code > Usage');
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });

    rerender(<Page breadcrumbs={[FRAMES]} leaf="Claude Code" />);
    expect(screen.getByTestId('trail').textContent).toBe('Frames > Claude Code');
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });
});
