import { preview } from '@noemata/stories/.storybook/preview.ts';
import { StoryRouter } from '../../components/elements/testing/story_router.tsx';
import { TopBar } from '../../components/chrome/top_bar/top_bar.tsx';
import { TopBarProvider } from '../../components/chrome/top_bar/top_bar_provider.tsx';
import { TopBarScope } from '../../components/chrome/top_bar/top_bar_scope.tsx';
import { PublishButton } from './publish_button.tsx';

const meta = preview.meta({
  title: 'Pages/PublishPage/PublishButton',
  component: PublishButton,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <StoryRouter pathname="/@frames/@opentelemetry">
        <TopBarProvider>
          <Story />
        </TopBarProvider>
      </StoryRouter>
    ),
  ],
});

/** The button in the real top bar. */
function InTopBar({ count, conflicts }: { count: number; conflicts: number }) {
  return (
    <TopBarScope label="Frames">
      <TopBarScope label="OpenTelemetry">
        <TopBar draftCounts={{ changes: count - conflicts, conflicts }} />
      </TopBarScope>
    </TopBarScope>
  );
}

export const Pending = meta.story({
  name: 'Pending changes',
  render: () => <InTopBar count={10} conflicts={0} />,
});

export const WithConflicts = meta.story({
  name: 'Pending changes with conflicts',
  render: () => <InTopBar count={12} conflicts={2} />,
});

export const NothingPending = meta.story({
  name: 'Nothing to publish',
  render: () => <InTopBar count={0} conflicts={0} />,
});
