import { useEffect, useState } from 'react';
import { concat, map, of, scan, switchMap, timer } from 'rxjs';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { userEvent, waitFor, within } from 'storybook/test';
import { Box } from '@chakra-ui/react';
import { LuLayoutDashboard } from 'react-icons/lu';
import { createCommandStore, type CommandStore } from '../command/command_store.ts';
import { CommandPalette } from '../command/command_palette.tsx';
import type { Command, CommandSearchProvider } from '../command/command_types.ts';

/** Returns each link command's href; these stories render outside the app router. */
function commandHref(command: Command): string | undefined {
  return command.href;
}

/**
 * Design stories for the frame search UX: results grouped into headerless
 * blocks (hairline between blocks), capped at three rows per group with an
 * expandable "N more…" row, the fully-qualified frame id on every second
 * line, and streamed (append-only) arrival — direct frames first (one shared
 * block), parameterized groups as their DB lookups resolve, with the
 * searching indicator staying on until the last lookup settles.
 *
 * The commands here are hand-built mocks shaped like the frame search
 * provider's output; the catalog/provider wiring is a separate change.
 */

/** A frame result row: title on line 1, fully-qualified frame id on line 2. */
function frameCommand(id: string, label: string, group?: string): Command {
  return {
    id: `frame:/@frames/${id}`,
    label,
    description: id,
    icon: <LuLayoutDashboard />,
    href: `/@frames/${id}`,
    group,
  };
}

/** The shared group collapsing all direct matches into one block. */
const DIRECT_GROUP = 'frames';

/**
 * Direct (non-parameterized) matches — resolved in-memory, so they arrive
 * first and lead the list as one shared block, itself capped at three rows.
 */
const directMatches: Command[] = [
  frameCommand('services', 'Services', DIRECT_GROUP),
  frameCommand('services/map', 'Service map', DIRECT_GROUP),
  frameCommand('services/alerts', 'Service alerts', DIRECT_GROUP),
  frameCommand('services/deps', 'Service dependencies', DIRECT_GROUP),
  frameCommand('services/slos', 'Service SLOs', DIRECT_GROUP),
  frameCommand('services/costs', 'Service costs', DIRECT_GROUP),
];

/** otel-demo service names — the realistic tuple set for `query="service"`. */
const SERVICE_NAMES = [
  'accountingservice',
  'adservice',
  'cartservice',
  'checkoutservice',
  'currencyservice',
  'emailservice',
  'frauddetectionservice',
  'paymentservice',
  'productcatalogservice',
  'quoteservice',
  'recommendationservice',
  'shippingservice',
];

/** `services/{ServiceName}` expanded — one instance per matching tuple. */
const serviceInstances: Command[] = SERVICE_NAMES.map((name) =>
  frameCommand(`services/${name}`, name, 'services/{ServiceName}'),
);

/** `services/{ServiceName}/logs` — same tuples through a second frame. */
const serviceLogInstances: Command[] = SERVICE_NAMES.slice(0, 6).map((name) =>
  frameCommand(`services/${name}/logs`, `${name} logs`, 'services/{ServiceName}/logs'),
);

/** A small group (≤ 3 instances) — renders without a "more…" row. */
const hostInstances: Command[] = ['service-mesh-gw-1', 'service-mesh-gw-2'].map((name) =>
  frameCommand(`hosts/${name}`, name, 'hosts/{HostName}'),
);

const allResults: Command[] = [
  ...directMatches,
  ...serviceInstances,
  ...serviceLogInstances,
  ...hostInstances,
];

function useStoryStore(provider: CommandSearchProvider): CommandStore {
  const [store] = useState(createCommandStore);

  useEffect(() => store.registerProvider(provider), [store, provider]);

  return store;
}

/** Emits the full mock result set synchronously for any query. */
const staticProvider: CommandSearchProvider = (query$) =>
  query$.pipe(map(() => ({ commands: allResults })));

/**
 * Models the two-phase, streamed search: direct matches emit immediately,
 * then each parameterized group appends as its (mock) DB lookup resolves —
 * earlier emissions never reorder, and `pending` keeps the input's searching
 * indicator on until the last lookup lands.
 */
const streamingProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    switchMap(() =>
      concat(
        of({ batch: directMatches, pending: true }),
        timer(900).pipe(map(() => ({ batch: serviceInstances, pending: true }))),
        timer(700).pipe(map(() => ({ batch: serviceLogInstances, pending: true }))),
        timer(800).pipe(map(() => ({ batch: hostInstances, pending: false }))),
      ).pipe(
        scan(
          (accumulated, { batch, pending }) => ({
            commands: [...accumulated.commands, ...batch],
            pending,
          }),
          { commands: [] as Command[], pending: true },
        ),
      ),
    ),
  );

function PaletteFrame({ children }: { children: React.ReactNode }) {
  return <Box width="560px">{children}</Box>;
}

const meta = preview.meta({
  title: 'Chrome/Command/Frame search',
  parameters: { layout: 'centered' },
});

function GroupedPalette({ provider }: { provider: CommandSearchProvider }) {
  const store = useStoryStore(provider);
  return (
    <PaletteFrame>
      <CommandPalette
        store={store}
        commandHref={commandHref}
        initialQuery="service"
        visibleItems={9}
      />
    </PaletteFrame>
  );
}

export const GroupedResults = meta.story({
  name: 'Grouped results (collapsed)',
  render: () => <GroupedPalette provider={staticProvider} />,
});

export const ExpandedGroup = meta.story({
  name: 'Group expanded via "more…" row',
  render: () => <GroupedPalette provider={staticProvider} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const more = await canvas.findByText('9 more…');
    await userEvent.click(more);
    await waitFor(() => canvas.getByText('shippingservice'));
  },
});

export const StreamingArrival = meta.story({
  name: 'Streamed arrival (append-only)',
  render: () => <GroupedPalette provider={streamingProvider} />,
});

function DefaultHeightPalette() {
  const store = useStoryStore(staticProvider);
  return (
    <PaletteFrame>
      <CommandPalette store={store} commandHref={commandHref} initialQuery="service" />
    </PaletteFrame>
  );
}

export const DefaultHeight = meta.story({
  name: 'Default height (5 rows, scrolls)',
  render: () => <DefaultHeightPalette />,
});

/**
 * Long titles and deep ids exercising per-line truncation inside a group.
 */
const overflowInstances: Command[] = Array.from({ length: 5 }, (_, i) =>
  frameCommand(
    `services/productcatalogservice/operations/GET-api-v2-products-categories-${i}-items-inventory`,
    `GET /api/v2/products/categories/${i}/items/inventory with-extremely-long-operation-suffix`,
    'services/{ServiceName}/operations/{Operation}',
  ),
);

const overflowProvider: CommandSearchProvider = (query$) =>
  query$.pipe(map(() => ({ commands: [...directMatches, ...overflowInstances] })));

function OverflowPalette() {
  const store = useStoryStore(overflowProvider);
  return (
    <PaletteFrame>
      <CommandPalette
        store={store}
        commandHref={commandHref}
        initialQuery="service"
        visibleItems={7}
      />
    </PaletteFrame>
  );
}

export const Truncation = meta.story({
  name: 'Long titles & ids (truncation)',
  render: () => <OverflowPalette />,
});
