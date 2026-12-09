import { describe, expect, it } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type { FrameDefinitionOverride } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { diagnosticIds, serializeDiagnostics } from '../testing/serialize_diagnostics.ts';
import type { FrameStore } from './frame_store.ts';

/**
 * Schema validation is memoized per document instance
 * ({@link import('./collect_schema_issues.ts').collectSchemaIssues}), so the
 * failure mode these tests exist for is a genuinely invalid document passing
 * because a stale result was served for a path that previously validated.
 *
 * Each case therefore validates the *same path* successfully first, then breaks
 * it, and asserts the break is caught — across every route by which an edit
 * reaches the store: an explicit `invalidate()`, the watcher/HMR change feed,
 * and the `.overrides` overlay layer.
 */

const FRAME = '@frames/root/index.frame.json';
const OVERRIDES = '@frames/root/index.frame.overrides.json';

function frame(definition: Partial<FrameDefinition> = {}): FrameDefinition {
  return {
    settings: named('Base'),
    view: { tables: { requests: { table: {} } } },
    ...definition,
  };
}

/**
 * A frame carries no title, so `settings.default_timerange` is the scalar these
 * tests watch a layer set. Each name maps to a distinct window, because the
 * field is pattern-validated and cannot hold the name itself.
 */
const WINDOWS: Record<string, string> = {
  Base: 'now-1h',
  Overrides: 'now-2h',
  Fixed: 'now-4h',
};

function named(name: string): FrameSettings {
  return { default_timerange: { from: WINDOWS[name]! } };
}

/** The name {@link named} encoded, or `undefined` when no layer set one. */
function nameOf(settings: FrameSettings | undefined): string | undefined {
  const from = settings?.default_timerange?.from;
  return Object.keys(WINDOWS).find((name) => WINDOWS[name] === from);
}

/** A frame whose `view` is a number — a plain schema violation, so seeded as raw text. */
const INVALID_FRAME = JSON.stringify({ ...frame(), view: 42 });

const INVALID_FRAME_ERROR =
  '@frames/root/index.frame.json:1:60 /view Instance type "number" is invalid. Expected "object".';
const INVALID_SETTINGS_ERROR =
  '@frames/root/index.frame.overrides.json:1:13 /settings Instance type "number" is invalid. Expected "object".';

async function makeStore(initial: Record<string, FrameFixtureFile>) {
  const files = await createFrameFixture(initial);
  return { store: files.store(), write: files.write, remove: files.remove };
}

/** Returns the serialized error diagnostics for the frame `routeId`. */
async function validationErrors(store: FrameStore, routeId: string): Promise<string[]> {
  const { diagnostics } = await store.validateAll();
  return serializeDiagnostics(diagnostics.errors.filter(({ id }) => id === routeId));
}

async function waitForRevision(store: FrameStore, routeId: string, from: number): Promise<void> {
  for (let i = 0; i < 50 && store.getRouteRevision(routeId) === from; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe('FrameStore schema validation after a prior successful validation', () => {
  it('catches a schema error introduced by an edit + invalidate()', async () => {
    const { store, write } = await makeStore({ [FRAME]: frame() });

    // Validate the path successfully first — this is what populates the memo.
    expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Base');
    expect(await validationErrors(store, 'root')).toEqual([]);

    await write(FRAME, INVALID_FRAME);

    expect(await validationErrors(store, 'root')).toEqual([INVALID_FRAME_ERROR]);
  });

  it('catches a schema error introduced through the watcher/HMR change feed', async () => {
    const { store, write } = await makeStore({ [FRAME]: frame() });

    expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Base');
    expect(await validationErrors(store, 'root')).toEqual([]);
    const before = store.getRouteRevision('root');

    await write(FRAME, INVALID_FRAME);
    await waitForRevision(store, 'root', before);

    expect(await validationErrors(store, 'root')).toEqual([INVALID_FRAME_ERROR]);
  });

  it('reports the error again on a repeated validation rather than passing the second time', async () => {
    const { store, write } = await makeStore({ [FRAME]: frame() });

    expect(await validationErrors(store, 'root')).toEqual([]);
    await write(FRAME, INVALID_FRAME);

    // The broken document is itself memoized, so the *failure* must replay too.
    expect(await validationErrors(store, 'root')).toEqual([INVALID_FRAME_ERROR]);
    expect(await validationErrors(store, 'root')).toEqual([INVALID_FRAME_ERROR]);
  });

  it('surfaces the error through a validation of every frame', async () => {
    const { store, write } = await makeStore({ [FRAME]: frame() });

    expect((await store.validateAll()).diagnostics.errors).toEqual([]);

    await write(FRAME, INVALID_FRAME);

    const { diagnostics } = await store.validateAll();
    expect(diagnosticIds(diagnostics.errors)).toEqual(['root']);
  });

  it('re-validates a frame whose fix is applied after it broke', async () => {
    const { store, write } = await makeStore({ [FRAME]: INVALID_FRAME });

    expect(await validationErrors(store, 'root')).toEqual([INVALID_FRAME_ERROR]);

    await write(FRAME, frame({ settings: named('Fixed') }));

    expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Fixed');
  });

  describe('.overrides overlays', () => {
    it('catches a schema error introduced by editing the overlay', async () => {
      const { store, write } = await makeStore({
        [FRAME]: frame(),
        [OVERRIDES]: { settings: named('Overrides') } satisfies FrameDefinitionOverride,
      });

      expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Overrides');
      expect(await validationErrors(store, 'root')).toEqual([]);

      await write(OVERRIDES, JSON.stringify({ scope: { params: ['X'] } }));

      expect(await validationErrors(store, 'root')).toEqual([
        '@frames/root/index.frame.overrides.json:1:10 /scope Unexpected property "params"',
      ]);
    });

    it('catches an overlay edit delivered through the watcher/HMR change feed', async () => {
      const { store, write } = await makeStore({
        [FRAME]: frame(),
        [OVERRIDES]: { settings: named('Overrides') } satisfies FrameDefinitionOverride,
      });

      expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Overrides');
      expect(await validationErrors(store, 'root')).toEqual([]);
      const before = store.getRouteRevision('root');

      await write(OVERRIDES, JSON.stringify({ settings: 42 }));
      await waitForRevision(store, 'root', before);

      expect(await validationErrors(store, 'root')).toEqual([INVALID_SETTINGS_ERROR]);
    });

    it('catches a newly-added overlay that breaks a frame validated without one', async () => {
      const { store, write } = await makeStore({ [FRAME]: frame() });

      expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Base');
      expect(await validationErrors(store, 'root')).toEqual([]);

      await write(OVERRIDES, JSON.stringify({ settings: 42 }));

      expect(await validationErrors(store, 'root')).toEqual([INVALID_SETTINGS_ERROR]);
    });

    it('catches an overlay edit that only breaks the merged document', async () => {
      const { store, write } = await makeStore({
        [FRAME]: frame(),
        [OVERRIDES]: { settings: named('Overrides') } satisfies FrameDefinitionOverride,
      });

      expect(nameOf((await store.resolveView('root')).page.settings)).toBe('Overrides');
      expect(await validationErrors(store, 'root')).toEqual([]);

      // Valid as an overlay in isolation; invalid once merged onto the base.
      await write(OVERRIDES, JSON.stringify({ settings: 42 }));

      expect(await validationErrors(store, 'root')).toEqual([INVALID_SETTINGS_ERROR]);
    });
  });
});
