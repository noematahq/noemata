import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box, Flex } from '@chakra-ui/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { useMemo, type ReactNode } from 'react';
import { NavBar } from './nav_bar.tsx';

const STORAGE_KEY = 'noemata:nav-bar:state';

/**
 * The rail reads its location from the router and its expanded state from
 * localStorage (shared across tabs and hook instances), so each story seeds
 * both before rendering.
 */
function RailStory({ path, open = true }: { path: string; open?: boolean }) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ isOpen: open }));

  const content: ReactNode = (
    <Flex height="100vh" bg="bg" color="fg">
      <NavBar />
      <Box flex="1" minW={0} padding="lg">
        <Box height="24" borderRadius="xs" bg="bg.muted" />
      </Box>
    </Flex>
  );
  const router = useMemo(() => {
    const rootRoute = createRootRoute({ component: () => <>{content}</> });
    return createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: [path] }),
    });
  }, [content, path]);
  return <RouterProvider router={router} />;
}

const meta = preview.meta({
  title: 'Chrome/NavBar',
  component: NavBar,
  parameters: { layout: 'fullscreen' },
});

export const OnAFramePage = meta.story({
  name: 'On a page of a parameterized frame',
  render: () => <RailStory path="/@frames/@opentelemetry/services/checkout/logs" />,
});

export const OnAFrame = meta.story({
  name: 'On a parameterized frame',
  render: () => <RailStory path="/@frames/@opentelemetry/services/checkout" />,
});

export const OnAMarkdownFile = meta.story({
  name: 'On a markdown file',
  render: () => <RailStory path="/@frames/@noemata/docs/frames.md" />,
});

export const ParameterizedChildren = meta.story({
  name: 'On a frame with parameterized children',
  render: () => <RailStory path="/@frames/@claude_code/sessions" />,
});

export const Expanded = meta.story({
  name: 'Expanded (nothing selected, home)',
  render: () => <RailStory path="/" />,
});

export const Collapsed = meta.story({
  name: 'Collapsed',
  render: () => <RailStory path="/@frames/@opentelemetry/services/checkout" open={false} />,
});
