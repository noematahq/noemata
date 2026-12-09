// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { FileAccess } from './file_access.ts';
import { FileStatusBar } from './file_status_bar.tsx';

afterEach(() => {
  cleanup();
});

const MANAGED: FileAccess = {
  type: 'managed',
  integrationId: 'clickhouse',
  overlayPath: '@frames/@clickhouse/index.frame.overrides.json',
};

function renderBar(access: FileAccess, overlayExists: boolean) {
  const calls: string[] = [];
  render(
    <ChakraProvider value={defaultSystem}>
      <FileStatusBar
        path="@frames/@clickhouse/index.frame.json"
        access={access}
        overlayExists={overlayExists}
        onRevealFolder={(path) => calls.push(`reveal ${path}`)}
        onOpenFile={(path) => calls.push(`open ${path}`)}
      />
    </ChakraProvider>,
  );
  return calls;
}

describe('FileStatusBar', () => {
  it('reveals a clicked folder and opens an existing overlay', () => {
    const calls = renderBar(MANAGED, true);
    fireEvent.click(screen.getByText('@clickhouse'));
    fireEvent.click(screen.getByText('@frames'));
    fireEvent.click(screen.getByText('Edit overrides'));
    expect(calls).toEqual([
      'reveal @frames/@clickhouse',
      'reveal @frames',
      'open @frames/@clickhouse/index.frame.overrides.json',
    ]);
  });

  it('shows the read-only state only for read-only files, and the overlay link only when it exists', () => {
    const state = (access: FileAccess, overlayExists: boolean) => {
      renderBar(access, overlayExists);
      const shown = {
        readOnly: screen.queryByText('Read-only') !== null,
        overrides: screen.queryByText('Edit overrides') !== null,
      };
      cleanup();
      return shown;
    };
    expect({
      writable: state({ type: 'writable' }, false),
      managedWithoutOverlay: state(MANAGED, false),
      managedWithOverlay: state(MANAGED, true),
    }).toEqual({
      writable: { readOnly: false, overrides: false },
      managedWithoutOverlay: { readOnly: true, overrides: false },
      managedWithOverlay: { readOnly: true, overrides: true },
    });
  });
});
