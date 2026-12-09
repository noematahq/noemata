// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ResolvedFileTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { fileHref } from '../../pages/workspace/file_href.ts';
import { useFileLinkInterceptor } from './use_file_link_interceptor.ts';

afterEach(() => {
  cleanup();
});

function Links({ open }: { open: (file: ResolvedFileTarget['file']) => void }) {
  useFileLinkInterceptor(open);
  return (
    <>
      <a href={fileHref({ path: '@frames/a.frame.json', entry: null })}>File</a>
      <a href={fileHref({ path: '@frames/b.workflows.json', entry: 'errors' })}>Entry</a>
      <a href="/@frames/services">Frame</a>
      <div onClick={(event) => event.preventDefault()}>
        <a href={fileHref({ path: '@frames/c.frame.json', entry: null })}>Claimed</a>
      </div>
    </>
  );
}

describe('useFileLinkInterceptor', () => {
  it('opens the file of a plain click on a file link and leaves other clicks alone', () => {
    const opened: ResolvedFileTarget['file'][] = [];
    const cancelled: string[] = [];
    // Prevents navigation as the route interceptor does. The listener is
    // removed after the test, because test files share the document.
    const listening = new AbortController();
    document.addEventListener(
      'click',
      (event) => {
        if (event.defaultPrevented) {
          cancelled.push((event.target as HTMLElement).textContent ?? '');
        }
        event.preventDefault();
      },
      { signal: listening.signal },
    );
    const { getByText } = render(<Links open={(file) => opened.push(file)} />);

    try {
      fireEvent.click(getByText('File'));
      fireEvent.click(getByText('Entry'));
      fireEvent.click(getByText('Frame'));
      fireEvent.click(getByText('Claimed'));
      fireEvent.click(getByText('File'), { metaKey: true });
    } finally {
      listening.abort();
    }

    expect({ opened, cancelled }).toEqual({
      opened: [
        { path: '@frames/a.frame.json', entry: null },
        { path: '@frames/b.workflows.json', entry: 'errors' },
      ],
      cancelled: ['File', 'Entry', 'Claimed'],
    });
  });
});
