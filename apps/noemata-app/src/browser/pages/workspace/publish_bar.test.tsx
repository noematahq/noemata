// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { RequiredVersionBumpDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { PublishBar } from './publish_bar.tsx';

afterEach(() => {
  cleanup();
});

/** Publishes with `bump` and returns the warning and approval flag. */
function publishWith(bump: RequiredVersionBumpDTO | null) {
  const published: boolean[] = [];
  render(
    <ChakraProvider value={defaultSystem}>
      <PublishBar
        count={1}
        onPublish={(_message, bumpRequiredVersion) => published.push(bumpRequiredVersion)}
        onDiscardAll={() => {}}
        blocked={null}
        publishing={false}
        bump={bump}
      />
    </ChakraProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Publish 1 change/ }));
  const result = { warning: screen.queryByRole('note')?.textContent ?? null, published };
  cleanup();
  return result;
}

describe('PublishBar', () => {
  it('warns about a bump above the actions and approves it on publish', () => {
    expect({
      none: publishWith(null),
      bump: publishWith({
        summary: 'Every instance must support schema version 18',
        detail: 'Older instances stop serving the deployment.',
      }),
    }).toEqual({
      none: { warning: null, published: [false] },
      bump: {
        warning:
          'Every instance must support schema version 18Older instances stop serving the deployment.',
        published: [true],
      },
    });
  });
});
