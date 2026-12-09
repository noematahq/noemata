import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { FrameHomePage } from './frame_home_page.tsx';
import { RECENT_FRAMES_KEY, type RecentFrame } from './recent_frames.ts';

const meta = preview.meta({
  title: 'Pages/FrameHomePage',
  component: FrameHomePage,
  parameters: { layout: 'fullscreen' },
  // The page fills — and centers itself in — its route host. Give it a height,
  // or the story would render against an unconstrained (content-height) parent.
  decorators: [
    (Story) => (
      <Box height="100vh">
        <Story />
      </Box>
    ),
  ],
});

/**
 * Seed `localStorage` with `recents` (or clear it) before the page renders, so
 * the recent-frames section reflects a deterministic fixture rather than
 * whatever the browser accumulated. The store reads the key synchronously on
 * render, so writing here is enough.
 */
function seedRecents(recents: RecentFrame[]): void {
  // Write through the store (not `localStorage` directly): its in-memory cache
  // is authoritative, so an out-of-band `setItem` would be ignored on read.
  if (recents.length === 0) {
    localStorageStore.remove(RECENT_FRAMES_KEY);
  } else {
    localStorageStore.set(RECENT_FRAMES_KEY, recents);
  }
}

/** A first visit: nothing opened yet, so the list is a hint. */
export const Default = meta.story({
  name: 'Default',
  render: () => {
    seedRecents([]);
    return <FrameHomePage />;
  },
});

/** The steady state — the frames the user last had open, most recent first. */
export const WithRecentFrames = meta.story({
  name: 'With recent frames',
  render: () => {
    seedRecents([
      { frameId: 'services/checkout', title: 'checkout', openedAt: 1_700_000_300_000 },
      { frameId: 'services/cart', title: 'cart', openedAt: 1_700_000_200_000 },
      { frameId: 'hosts/web-01', title: 'web-01', openedAt: 1_700_000_100_000 },
    ]);
    return <FrameHomePage />;
  },
});
