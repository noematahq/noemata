import type { NotebookBlockPrefill } from './block_node.ts';

/** The fence-metadata attributes of a prefill (frame + pinned window), set keys only. */
export interface PrefillMetaAttrs {
  frame?: string;
  from?: string;
  to?: string;
}

/**
 * The fence metadata a new cell inherits from the host's prefill — the frame and
 * pinned window snapshot, without the prefill's `{}` body. Stamped onto a cell
 * created by converting a typed/pasted fence (which keeps its own source), so it
 * binds to the same view the Enter-on-fence shortcut would.
 */
export function prefillMetaAttrs(prefill: NotebookBlockPrefill | undefined): PrefillMetaAttrs {
  return {
    ...(prefill?.frame && { frame: prefill.frame }),
    ...(prefill?.from && { from: prefill.from }),
    ...(prefill?.to && { to: prefill.to }),
  };
}
