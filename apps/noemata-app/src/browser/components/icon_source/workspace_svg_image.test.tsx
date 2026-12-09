// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { FileChange } from '@noemata/cwd/file_tree';
import { WorkspaceContext } from '../../workspace/workspace_context.ts';
import type { WorkspaceContextValue } from '../../workspace/workspace_types.ts';
import { WorkspaceSvgImage } from './workspace_svg_image.tsx';

afterEach(() => {
  cleanup();
});

/** Creates a workspace backed by `files` and a function that notifies its subscribers. */
function workspaceOf(files: Map<string, string>) {
  const listeners: ((changes: readonly FileChange[]) => void)[] = [];
  const workspace = {
    workingDirectory: {
      read: async ({ path }: { path: string }) => {
        const text = files.get(path);
        if (text === undefined) {
          throw new Error(`no file at ${path}`);
        }
        return { path, hash: 'h', contents: { string: text } };
      },
      subscribe: (_scope: unknown, listener: (changes: readonly FileChange[]) => void) => {
        listeners.push(listener);
        return () => {};
      },
    },
  } as unknown as WorkspaceContextValue;
  return { workspace, change: () => listeners.forEach((listener) => listener([])) };
}

function renderImage(workspace: WorkspaceContextValue, path: string) {
  render(
    <WorkspaceContext.Provider value={workspace}>
      <WorkspaceSvgImage path={path} fallback={<span>fallback</span>} data-testid="icon" />
    </WorkspaceContext.Provider>,
  );
}

describe('WorkspaceSvgImage', () => {
  it('renders the SVG as an image and reloads it after a workspace change', async () => {
    const files = new Map([['@frames/@acme/icon.svg', '<svg id="a"/>']]);
    const { workspace, change } = workspaceOf(files);
    renderImage(workspace, '@frames/@acme/icon.svg');

    const href = (icon: Element) => icon.querySelector('image')?.getAttribute('href');
    const first = href(await screen.findByTestId('icon'));
    files.set('@frames/@acme/icon.svg', '<svg id="b"/>');
    await act(async () => change());
    expect([first, href(screen.getByTestId('icon'))]).toEqual([
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg id="a"/>')}`,
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg id="b"/>')}`,
    ]);
  });

  it('shows the fallback when the file cannot be read', async () => {
    renderImage(workspaceOf(new Map()).workspace, '@frames/@acme/missing.svg');
    expect(await screen.findByText('fallback')).not.toBeNull();
  });
});
