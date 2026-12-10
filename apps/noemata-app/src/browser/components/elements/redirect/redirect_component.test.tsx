// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { useRouterState } from '@tanstack/react-router';
import { toaster } from '../../../ui/toaster_instance.ts';
import { StoryRouter } from '../testing/story_router.tsx';
import { RedirectComponent } from './redirect_component.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Location() {
  const href = useRouterState({ select: (state) => state.location.href });
  return <output>{href}</output>;
}

describe('RedirectComponent', () => {
  it('navigates to a frame target once and shows the notification', async () => {
    const toasts = vi.spyOn(toaster, 'create').mockReturnValue('toast');
    const { findByText } = render(
      <StoryRouter pathname="/@frames/+/manage/connectors/new">
        <RedirectComponent
          to={{ frame_id: '+/manage/connectors' }}
          notify={{ level: 'success', message: 'Created the connector slack.' }}
        />
        <Location />
      </StoryRouter>,
    );
    await findByText('/@frames/+/manage/connectors');
    await waitFor(() => {
      expect(toasts.mock.calls).toEqual([
        [{ type: 'success', title: 'Created the connector slack.' }],
      ]);
    });
  });

  it('replaces the history entry for an external URL', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => undefined);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    render(
      <StoryRouter pathname="/@frames/+/manage/connectors/new">
        <RedirectComponent to={{ url: 'https://example.com/done' }} notify={null} />
      </StoryRouter>,
    );
    await waitFor(() => {
      expect(replace.mock.calls).toEqual([['https://example.com/done']]);
    });
    expect(assign).not.toHaveBeenCalled();
  });

  it('does nothing for an empty target', async () => {
    const toasts = vi.spyOn(toaster, 'create').mockReturnValue('toast');
    const { findByText } = render(
      <StoryRouter pathname="/@frames/+/manage/connectors/new">
        <RedirectComponent to={null} notify={null} />
        <Location />
      </StoryRouter>,
    );
    await findByText('/@frames/+/manage/connectors/new');
    expect(toasts).not.toHaveBeenCalled();
  });
});
