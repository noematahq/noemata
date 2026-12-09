/**
 * One-shot signal that a block was just inserted by the user (typing a ```block
 * fence), so the next embedded-block node view to mount focuses its source
 * editor. Set by the block-creating extensions and consumed once by the node
 * view — loaded blocks (no preceding signal) never steal focus.
 */
let pending = false;

export function signalBlockCreated(): void {
  pending = true;
}

export function consumeBlockCreated(): boolean {
  const was = pending;
  pending = false;
  return was;
}
