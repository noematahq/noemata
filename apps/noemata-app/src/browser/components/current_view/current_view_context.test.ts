import { describe, expect, it } from 'vitest';
import { CurrentViewRegistry, type AgentView, type OpenNotebook } from './current_view_context.ts';

function view(frameId: string): AgentView {
  return {
    title: frameId,
    path: frameId,
    frame: { route: frameId, frame_id: frameId },
    file: null,
    open_notebook: null,
    context: null,
    meta: [],
  };
}

function notebook(path: string, title = ''): OpenNotebook {
  return { title, file: { workspace_path: path, absolute_path: null } };
}

describe('CurrentViewRegistry', () => {
  it('returns null when nothing is registered', () => {
    expect(new CurrentViewRegistry().current()).toBeNull();
  });

  it('returns the deepest registered view', () => {
    const registry = new CurrentViewRegistry();
    registry.set(Symbol(), { depth: 0, view: view('outer') });
    registry.set(Symbol(), { depth: 1, view: view('inner') });
    expect(registry.current()?.frame?.route).toBe('inner');
  });

  it('uses depth rather than registration order', () => {
    const registry = new CurrentViewRegistry();
    registry.set(Symbol(), { depth: 2, view: view('deep') });
    registry.set(Symbol(), { depth: 1, view: view('shallow') });
    expect(registry.current()?.frame?.route).toBe('deep');
  });

  it('skips null views and falls back to a shallower non-null one', () => {
    const registry = new CurrentViewRegistry();
    registry.set(Symbol(), { depth: 0, view: view('outer') });
    registry.set(Symbol(), { depth: 1, view: null });
    expect(registry.current()?.frame?.route).toBe('outer');
  });

  it('uses the deepest view and merges metadata from outer to inner scopes', () => {
    const registry = new CurrentViewRegistry();
    registry.set(Symbol(), {
      depth: 0,
      view: { ...view('outer'), meta: [{ content: 'outer-fact' }] },
    });
    registry.set(Symbol(), {
      depth: 1,
      view: { ...view('inner'), meta: [{ content: 'inner-fact' }] },
    });
    const current = registry.current();
    // Title, path, and frame come from the deepest view.
    expect(current?.title).toBe('inner');
    expect(current?.path).toBe('inner');
    expect(current?.frame?.route).toBe('inner');
    // Metadata includes entries from outer views first.
    expect(current?.meta.map((entry) => entry.content)).toEqual(['outer-fact', 'inner-fact']);
  });

  it('includes the open notebook in the current view', () => {
    const registry = new CurrentViewRegistry();
    registry.set(Symbol(), { depth: 0, view: view('services') });
    registry.setOpenNotebook(() => notebook('.local/notebooks/draft/index.md'));
    expect(registry.current()?.open_notebook?.workspace_path).toBe(
      '.local/notebooks/draft/index.md',
    );
    // The route view remains current when a notebook is open.
    expect(registry.current()?.frame?.route).toBe('services');
  });

  it('uses the open notebook as the view when no route view exists', () => {
    const registry = new CurrentViewRegistry();
    registry.setOpenNotebook(() => notebook('.local/notebooks/draft/index.md'));
    const current = registry.current();
    expect(current?.path).toBe('.local/notebooks/draft/index.md');
    // Uses the folder name instead of `index.md` when no title exists.
    expect(current?.title).toBe('draft');
    expect(current?.frame).toBeNull();
    expect(current?.open_notebook?.workspace_path).toBe('.local/notebooks/draft/index.md');
  });

  it('uses the notebook title when one is set', () => {
    const registry = new CurrentViewRegistry();
    registry.setOpenNotebook(() =>
      notebook('.local/notebooks/draft/index.md', 'Incident timeline'),
    );
    expect(registry.current()?.title).toBe('Incident timeline');
  });

  it('returns null when neither a view nor an open notebook is present', () => {
    const registry = new CurrentViewRegistry();
    registry.setOpenNotebook(() => notebook('.local/notebooks/draft/index.md'));
    registry.setOpenNotebook(null);
    expect(registry.current()).toBeNull();
  });

  it('drops a view when its scope unmounts', () => {
    const registry = new CurrentViewRegistry();
    const outer = Symbol();
    const inner = Symbol();
    registry.set(outer, { depth: 0, view: view('outer') });
    registry.set(inner, { depth: 1, view: view('inner') });
    registry.delete(inner);
    expect(registry.current()?.frame?.route).toBe('outer');
    registry.delete(outer);
    expect(registry.current()).toBeNull();
  });
});
