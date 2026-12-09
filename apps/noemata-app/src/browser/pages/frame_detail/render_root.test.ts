import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { frameRuntimeRoute } from '@noemata/frames/shared/db/frame_runtime_route.ts';
import {
  markdownRenderRoot,
  notebookRenderRoot,
  pageRenderRoot,
  useRenderRoot,
  type RootRouteView,
} from './render_root.ts';

const ROUTE = frameRuntimeRoute({
  routeId: 'services/{ServiceName}',
  frameId: 'services/checkout',
  hostFrameId: 'services/checkout',
  viewSourceId: 'services/{ServiceName}',
});

const PAGE_VIEW: RootRouteView = {
  route: ROUTE,
  local: false,
  pageId: 'services/{ServiceName}',
};

describe('render roots', () => {
  it('names the route page, or no page under a page override', () => {
    const frameServed = { ...PAGE_VIEW, pageId: null };
    expect({
      page: pageRenderRoot(PAGE_VIEW, false),
      overridden: pageRenderRoot(PAGE_VIEW, true),
      frameServed: pageRenderRoot(frameServed, false),
    }).toEqual({
      page: { route: ROUTE, pageId: 'services/{ServiceName}', local: false },
      overridden: { route: ROUTE, pageId: null, local: false },
      frameServed: { route: ROUTE, pageId: null, local: false },
    });
  });

  it('names the nearest frame of a Markdown route as its route and the file as its page', () => {
    expect({
      framed: markdownRenderRoot(
        { route: ROUTE, local: false },
        '@frames/services/{ServiceName}/runbook.md',
      ),
      frameless: markdownRenderRoot(null, '@frames/notes/.local/scratch.md'),
    }).toEqual({
      framed: { route: ROUTE, pageId: 'services/{ServiceName}/runbook.md', local: false },
      frameless: { route: null, pageId: 'notes/.local/scratch.md', local: true },
    });
  });

  it('gives a notebook no route, and its file as the page once saved', () => {
    expect({
      saved: notebookRenderRoot('@frames/notes/latency.md', false),
      draft: notebookRenderRoot(null, false),
    }).toEqual({
      saved: { route: null, pageId: 'notes/latency.md', local: false },
      draft: { route: null, pageId: null, local: false },
    });
  });

  it('keeps the previous root while its values are equal', () => {
    const { result, rerender } = renderHook(
      ({ overridden }: { overridden: boolean }) =>
        useRenderRoot(pageRenderRoot({ ...PAGE_VIEW }, overridden)),
      { initialProps: { overridden: false } },
    );
    const first = result.current;
    rerender({ overridden: false });
    const same = result.current;
    rerender({ overridden: true });
    expect({ same: same === first, changed: result.current === first }).toEqual({
      same: true,
      changed: false,
    });
  });
});
