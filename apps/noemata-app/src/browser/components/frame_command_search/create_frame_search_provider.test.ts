import { firstValueFrom, map, of, tap, type Observable } from 'rxjs';
import { describe, it, expect } from 'vitest';
import type { FrameCatalog } from '@noemata/frames/shared/store/frame_catalog.ts';
import {
  DEFAULT_CATALOG_TIME_BOUND,
  type CatalogTimeBound,
  type FrameEntry,
  type FrameSearchEmission,
} from '@noemata/frames/shared/store/frame_store_types.ts';
import { createFrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import type { Command } from '../command/command_types.ts';
import { createFrameSearchProvider } from './create_frame_search_provider.tsx';

function entry(
  id: string,
  title: string,
  options: { params?: Record<string, string> } = {},
): FrameEntry {
  return {
    id,
    title,
    viewSourceId: id,
    ...(options.params ? { params: options.params } : {}),
  };
}

/**
 * A catalog whose `search$` emits `entries` verbatim for any query. The real
 * filtering, parameterized-frame expansion, and sorting live in
 * `FrameCatalog.search$` and are covered by `frame_catalog.test.ts`; here we
 * only exercise the entry → command mapping the provider adds on top.
 */
function catalogEmitting(entries: FrameEntry[]): Pick<FrameCatalog, 'search$'> {
  return { search$: () => of({ entries, pending: false }) };
}

function serialize(commands: Command[]) {
  return commands.map((command) => ({
    id: command.id,
    label: command.label,
    description: command.description,
    href: command.href,
    carriesAmbientSearch: command.href === undefined ? undefined : command.carriesAmbientSearch,
    group: command.group,
  }));
}

/** Runs the provider for a single query and returns its first emission's commands. */
async function run(catalog: Pick<FrameCatalog, 'search$'>, query: string): Promise<Command[]> {
  const provider = createFrameSearchProvider(catalog, createFrameTitleRenderer(), () => null);
  const result = await firstValueFrom(provider(of(query)));
  return result.commands;
}

describe('createFrameSearchProvider', () => {
  it('maps each frame entry to a navigable command link with its id as description', async () => {
    const commands = await run(
      catalogEmitting([
        entry('@opentelemetry/services', 'Services'),
        entry('hello-world', 'Hello world'),
      ]),
      '',
    );

    // Direct frames share one block-forming group, so the palette collapses
    // them like a parameterized frame's instances.
    expect(serialize(commands)).toEqual([
      {
        id: 'frame:/@frames/@opentelemetry/services',
        label: 'Services',
        description: '@opentelemetry/services',
        href: '/@frames/@opentelemetry/services',
        carriesAmbientSearch: true,
        group: 'frames',
      },
      {
        id: 'frame:/@frames/hello-world',
        label: 'Hello world',
        description: 'hello-world',
        href: '/@frames/hello-world',
        carriesAmbientSearch: true,
        group: 'frames',
      },
    ]);
  });

  it('resolves an expanded parameterized instance via its params', async () => {
    const commands = await run(
      catalogEmitting([
        entry('services/{ServiceName}', '{{ServiceName}}', { params: { ServiceName: 'checkout' } }),
      ]),
      'check',
    );

    // The param substitutes into the `{ServiceName}` segment for the href, the
    // `{{ServiceName}}` title, and the frame id shown as the description;
    // the command id is keyed off the concrete href so sibling instances don't
    // collide on the shared route — which becomes the display `group`.
    expect(serialize(commands)).toEqual([
      {
        id: 'frame:/@frames/services/checkout',
        label: 'checkout',
        description: 'services/checkout',
        href: '/@frames/services/checkout',
        carriesAmbientSearch: true,
        group: 'services/{ServiceName}',
      },
    ]);
  });

  it('passes the emission pending flag through to the palette', async () => {
    const catalog: Pick<FrameCatalog, 'search$'> = {
      search$: () => of({ entries: [entry('services', 'Services')], pending: true }),
    };
    const provider = createFrameSearchProvider(catalog, createFrameTitleRenderer(), () => null);

    const result = await firstValueFrom(provider(of('serv')));

    // Expansion lookups still outstanding: the searching indicator stays on.
    expect(result.pending).toBe(true);
    expect(result.commands).toHaveLength(1);
  });

  it('forwards the query stream to the catalog', async () => {
    const seen: string[] = [];
    const catalog: Pick<FrameCatalog, 'search$'> = {
      search$: (query$: Observable<string>) =>
        query$.pipe(
          tap((query) => seen.push(query)),
          map((): FrameSearchEmission => ({ entries: [], pending: false })),
        ),
    };

    await run(catalog, 'checkout');

    expect(seen).toEqual(['checkout']);
  });

  it('owns a session-scoped time bound, defaulting to the last 15 minutes', async () => {
    let captured: CatalogTimeBound | undefined;
    const catalog: Pick<FrameCatalog, 'search$'> = {
      search$: (_query$: Observable<string>, timeBound$?: Observable<CatalogTimeBound>) => {
        timeBound$?.subscribe((bound) => {
          captured = bound;
        });
        return of<FrameSearchEmission>({ entries: [], pending: false });
      },
    };

    await run(catalog, 'checkout');

    // The provider supplies its own bound — the caller passes no time window.
    expect(captured).toBe(DEFAULT_CATALOG_TIME_BOUND);
  });
});
