import { useEffect, useState } from 'react';
import { map, switchMap, timer } from 'rxjs';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import {
  LuHouse,
  LuSettings,
  LuSun,
  LuMoon,
  LuFile,
  LuSearch,
  LuLayoutDashboard,
} from 'react-icons/lu';
import { createCommandStore, type CommandStore } from './command_store.ts';
import { CommandPalette } from './command_palette.tsx';
import type { Command, CommandSearchProvider, CommandSearchResult } from './command_types.ts';

/** Returns each link command's href; these stories render outside the app router. */
function commandHref(command: Command): string | undefined {
  return command.href;
}

/* ---------- helpers ---------- */

function useStoryStore(options?: {
  commands?: Command[];
  providers?: CommandSearchProvider[];
}): CommandStore {
  const [store] = useState(createCommandStore);

  useEffect(() => {
    const unregisters: Array<() => void> = [];
    if (options?.commands) {
      for (const cmd of options.commands) {
        unregisters.push(store.registerCommand(cmd));
      }
    }
    if (options?.providers) {
      for (const provider of options.providers) {
        unregisters.push(store.registerProvider(provider));
      }
    }
    return () => {
      for (const unregister of unregisters) {
        unregister();
      }
    };
  }, [store, options?.commands, options?.providers]);

  return store;
}

/* ---------- sample data ---------- */

const sampleCommands: Command[] = [
  {
    id: 'navigate:home',
    label: 'Go to Home',
    icon: <LuHouse />,
    shortcut: { key: 'h', meta: true, shift: true },
    execute: () => {},
  },
  {
    id: 'navigate:settings',
    label: 'Go to Settings',
    icon: <LuSettings />,
    execute: () => {},
  },
  {
    id: 'theme:light',
    label: 'Switch to Light Mode',
    icon: <LuSun />,
    execute: () => {},
  },
  {
    id: 'theme:dark',
    label: 'Switch to Dark Mode',
    icon: <LuMoon />,
    execute: () => {},
  },
];

const fileSearchProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    // `timer` models a 100ms async fetch; `switchMap` cancels the prior one when
    // the query changes.
    switchMap((query) =>
      timer(100).pipe(
        map(() => {
          const files = [
            'README.md',
            'package.json',
            'tsconfig.json',
            'src/index.ts',
            'src/app.tsx',
            'src/components/button.tsx',
            'src/components/modal.tsx',
            'src/utils/helpers.ts',
          ];
          const commands = files
            .filter((f) => f.toLowerCase().includes(query.toLowerCase()))
            .map((f): Command => ({
              id: `file:${f}`,
              label: f,
              icon: <LuFile />,
              execute: () => {},
            }));
          return { commands };
        }),
      ),
    ),
  );

const failingProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    switchMap(() =>
      timer(100).pipe(
        map((): CommandSearchResult => {
          throw new Error('Search backend unavailable');
        }),
      ),
    ),
  );

const slowProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    switchMap((query) =>
      timer(2000).pipe(
        map((): CommandSearchResult => ({
          commands: [
            {
              id: 'slow:result',
              label: `Slow result for "${query}"`,
              icon: <LuSearch />,
              execute: () => {},
            },
          ],
        })),
      ),
    ),
  );

/* ---------- palette frame ---------- */

function PaletteFrame({ children }: { children: React.ReactNode }) {
  return <Box width="560px">{children}</Box>;
}

/* ---------- stories ---------- */

const meta = preview.meta({
  title: 'Chrome/Command/Palette',
  parameters: { layout: 'centered' },
});

function EmptyPalette() {
  const store = useStoryStore();
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} />
    </PaletteFrame>
  );
}

export const EmptyState = meta.story({
  name: 'Empty (no commands)',
  render: () => <EmptyPalette />,
});

function StaticCommandsPalette() {
  const store = useStoryStore({ commands: sampleCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} />
    </PaletteFrame>
  );
}

export const WithStaticCommands = meta.story({
  name: 'Static commands',
  render: () => <StaticCommandsPalette />,
});

function PrefilledQueryPalette() {
  const store = useStoryStore({ commands: sampleCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="dark" />
    </PaletteFrame>
  );
}

export const WithSearchQuery = meta.story({
  name: 'Pre-filled search query',
  render: () => <PrefilledQueryPalette />,
});

function FileSearchPalette() {
  const store = useStoryStore({
    commands: sampleCommands,
    providers: [fileSearchProvider],
  });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="src" />
    </PaletteFrame>
  );
}

export const WithFileSearch = meta.story({
  name: 'Async file search provider',
  render: () => <FileSearchPalette />,
});

function SlowProviderPalette() {
  const store = useStoryStore({
    commands: sampleCommands,
    providers: [slowProvider],
  });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="test" />
    </PaletteFrame>
  );
}

export const SlowProviderStory = meta.story({
  name: 'Slow async provider (loading state)',
  render: () => <SlowProviderPalette />,
});

function FailingProviderPalette() {
  const store = useStoryStore({
    commands: sampleCommands,
    providers: [failingProvider],
  });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="go" />
    </PaletteFrame>
  );
}

export const FailingProviderStory = meta.story({
  name: 'Failing async provider (error banner, static results kept)',
  render: () => <FailingProviderPalette />,
});

function NoResultsPalette() {
  const store = useStoryStore({ commands: sampleCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="xyznonexistent" />
    </PaletteFrame>
  );
}

export const NoResults = meta.story({
  name: 'No matching results',
  render: () => <NoResultsPalette />,
});

const manyCommands: Command[] = Array.from({ length: 15 }, (_, i): Command => ({
  id: `cmd:${i}`,
  label: `Command ${i + 1} — ${['Open file', 'Run tests', 'Deploy', 'Search logs', 'Toggle theme', 'New window', 'Split editor', 'Close tab', 'Undo', 'Redo', 'Format document', 'Go to definition', 'Find references', 'Rename symbol', 'Git commit'][i]}`,
  icon: <LuFile />,
  execute: () => {},
}));

function OverflowPalette() {
  const store = useStoryStore({ commands: manyCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} visibleItems={6} />
    </PaletteFrame>
  );
}

export const Overflow = meta.story({
  name: 'Vertical overflow (visibleItems=6)',
  render: () => <OverflowPalette />,
});

/**
 * Many static commands (so the row list scrolls) plus a failing async provider
 * (so the error banner shows). Demonstrates the banner staying pinned outside
 * the scroll area while the rows scroll, and the message ellipsizing on one line.
 */
const longErrorProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    switchMap(() =>
      timer(100).pipe(
        map((): CommandSearchResult => {
          throw new Error(
            'Search backend unavailable — the upstream provider timed out after several retries and returned no results',
          );
        }),
      ),
    ),
  );

function OverflowWithErrorPalette() {
  const store = useStoryStore({ commands: manyCommands, providers: [longErrorProvider] });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} visibleItems={5} />
    </PaletteFrame>
  );
}

export const OverflowWithError = meta.story({
  name: 'Scrolling rows + pinned error banner',
  render: () => <OverflowWithErrorPalette />,
});

const linkCommands: Command[] = [
  {
    id: 'link:home',
    label: 'Home',
    icon: <LuHouse />,
    href: '/',
  },
  {
    id: 'link:settings',
    label: 'Settings',
    icon: <LuSettings />,
    href: '/settings',
  },
  {
    id: 'action:theme',
    label: 'Toggle theme',
    icon: <LuSun />,
    execute: () => {},
  },
  {
    id: 'link:docs',
    label: 'Documentation (external)',
    icon: <LuFile />,
    href: 'https://docs.example.com',
  },
];

function LinksPalette() {
  const store = useStoryStore({ commands: linkCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} />
    </PaletteFrame>
  );
}

export const WithLinks = meta.story({
  name: 'Commands with hrefs',
  render: () => <LinksPalette />,
});

/* ---------- two-line (breadcrumb) results ---------- */

/**
 * Frame-style results whose `description` renders the breadcrumb chain on a
 * second line beneath the title.
 */
const breadcrumbCommands: Command[] = [
  {
    id: 'frame:services/checkout',
    label: 'Checkout',
    description: 'Services',
    icon: <LuLayoutDashboard />,
    href: '/@frames/services/checkout',
  },
  {
    id: 'frame:services/checkout/endpoints',
    label: 'Endpoints',
    description: 'Services / Checkout',
    icon: <LuLayoutDashboard />,
    href: '/@frames/services/checkout/endpoints',
  },
  {
    id: 'frame:k8s/prod/api',
    label: 'api-server',
    description: 'Kubernetes / production / Workloads',
    icon: <LuLayoutDashboard />,
    href: '/@frames/k8s/production/api-server',
  },
];

function DoubleLinePalette() {
  const store = useStoryStore({ commands: breadcrumbCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} />
    </PaletteFrame>
  );
}

export const DoubleLine = meta.story({
  name: 'Two-line results (breadcrumb)',
  render: () => <DoubleLinePalette />,
});

/**
 * Mixes single-line commands (no `description`) with two-line breadcrumb
 * results to verify rows keep a consistent rhythm when heights differ.
 */
const mixedCommands: Command[] = [
  {
    id: 'action:new-frame',
    label: 'Create new frame',
    icon: <LuFile />,
    execute: () => {},
  },
  ...breadcrumbCommands,
  {
    id: 'action:toggle-theme',
    label: 'Toggle theme',
    icon: <LuSun />,
    shortcut: { key: 't', meta: true },
    execute: () => {},
  },
];

function MixedLinePalette() {
  const store = useStoryStore({ commands: mixedCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} />
    </PaletteFrame>
  );
}

export const MixedLines = meta.story({
  name: 'Mixed single & two-line results',
  render: () => <MixedLinePalette />,
});

/**
 * Long titles and deep breadcrumbs that exceed the row width, exercising
 * per-line truncation, alongside enough rows to force vertical scrolling.
 */
const overflowBreadcrumbCommands: Command[] = Array.from({ length: 12 }, (_, i): Command => {
  const depth = i + 1;
  return {
    id: `frame:deep/${i}`,
    label: `Endpoint ${depth}: GET /api/v2/services/checkout/orders/{orderId}/line-items/{lineItemId}`,
    description: Array.from({ length: depth }, (_, d) => `segment-${d + 1}-with-a-long-name`).join(
      ' / ',
    ),
    icon: <LuLayoutDashboard />,
    href: `/@frames/deep/${i}`,
  };
});

function OverflowDoubleLinePalette() {
  const store = useStoryStore({ commands: overflowBreadcrumbCommands });
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} visibleItems={5} />
    </PaletteFrame>
  );
}

export const OverflowDoubleLine = meta.story({
  name: 'Two-line overflow & truncation (visibleItems=5)',
  render: () => <OverflowDoubleLinePalette />,
});
