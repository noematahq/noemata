import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { StoryRouter } from '../../elements/testing/story_router.tsx';
import { TopBar } from './top_bar.tsx';
import { TopBarProvider } from './top_bar_provider.tsx';
import { TopBarScope } from './top_bar_scope.tsx';
import { TopBarDebug } from './top_bar_debug.tsx';
import { TopBarInspect } from './top_bar_inspect.tsx';

const meta = preview.meta({
  title: 'Chrome/TopBar',
  component: TopBar,
  parameters: { layout: 'fullscreen' },
  decorators: [
    // The rail's own toggle (logo, color mode, user menu) now lives outside
    // the top bar, so the route parked on here no longer affects it.
    (Story) => (
      <StoryRouter pathname="/@frames/services">
        <TopBarProvider>
          <Story />
        </TopBarProvider>
      </StoryRouter>
    ),
  ],
});

export const OneCrumb = meta.story({
  name: '1 crumb, page controls disabled',
  render: () => (
    <TopBarScope label="Frames">
      <TopBar />
    </TopBarScope>
  ),
});

export const TwoCrumbs = meta.story({
  name: '2 crumbs, page controls disabled',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="My Frame">
        <TopBar />
      </TopBarScope>
    </TopBarScope>
  ),
});

export const ThreeCrumbs = meta.story({
  name: '3 crumbs, page controls disabled',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="My Frame">
        <TopBarScope label="Settings">
          <TopBar />
        </TopBarScope>
      </TopBarScope>
    </TopBarScope>
  ),
});

export const NarrowCollapsed = meta.story({
  name: 'narrow bar, ancestors collapsed into menu',
  render: () => (
    // The trail is wider than this bar leaves it, so the ancestor crumbs
    // collapse behind the overflow menu next to the current page.
    <Box maxW="380px" borderInlineWidth="1px" borderColor="border.muted">
      <TopBarScope label="Frames">
        <TopBarScope label="Services">
          <TopBarScope label="checkout">
            <TopBarScope label="Errors">
              <TopBar />
            </TopBarScope>
          </TopBarScope>
        </TopBarScope>
      </TopBarScope>
    </Box>
  ),
});

/**
 * A deep trail ending in a long name. The trail collapses when it exceeds the
 * bar's width and expands when the box is wide enough for every crumb.
 */
export const DeepTrailLongName = meta.story({
  name: 'deep trail with a long name collapses when it does not fit',
  render: () => (
    <Box maxW="900px" borderInlineWidth="1px" borderColor="border.muted">
      <TopBarScope label="Frames">
        <TopBarScope label="OpenTelemetry">
          <TopBarScope label="Hosts">
            <TopBarScope label="Detections">
              <TopBarScope label="filesystem_filling_up">
                <TopBarScope label="filesystem_filling_up · web-01.example.com,/System/Volumes/Update/mnt1,/dev/disk3s1">
                  <TopBar />
                </TopBarScope>
              </TopBarScope>
            </TopBarScope>
          </TopBarScope>
        </TopBarScope>
      </TopBarScope>
    </Box>
  ),
});

export const PageControlsEnabled = meta.story({
  name: '2 crumbs, inspect and debug enabled',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="My Frame">
        <TopBarInspect active={false} onToggle={() => {}} />
        <TopBarDebug loading={false} />
        <TopBar />
      </TopBarScope>
    </TopBarScope>
  ),
});

export const PageControlsActive = meta.story({
  name: '2 crumbs, inspect active, debug loading',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="My Frame">
        <TopBarInspect active={true} onToggle={() => {}} />
        <TopBarDebug loading={true} />
        <TopBar />
      </TopBarScope>
    </TopBarScope>
  ),
});

export const InspectOnly = meta.story({
  name: '2 crumbs, inspect enabled, debug disabled',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="notes.md">
        <TopBarInspect active={false} onToggle={() => {}} />
        <TopBar />
      </TopBarScope>
    </TopBarScope>
  ),
});

export const WithPublish = meta.story({
  name: '2 crumbs, publish and page controls',
  render: () => (
    <TopBarScope label="Frames">
      <TopBarScope label="My Frame">
        <TopBarInspect active={false} onToggle={() => {}} />
        <TopBarDebug loading={false} />
        <TopBar draftCounts={{ changes: 3, conflicts: 0 }} />
      </TopBarScope>
    </TopBarScope>
  ),
});
