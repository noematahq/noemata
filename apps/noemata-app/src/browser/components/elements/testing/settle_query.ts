import { expect, userEvent, waitFor, type within } from 'storybook/test';

/**
 * Clicks a `TransitionHarness` settle button once the block's query is in
 * flight. The harness keeps the button disabled until then, and a block can
 * render its skeleton or loading overlay before it issues the query.
 */
export async function settleQuery(
  canvas: ReturnType<typeof within>,
  name: 'Resolve' | 'Empty' | 'Reject',
): Promise<void> {
  const button = canvas.getByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
}
