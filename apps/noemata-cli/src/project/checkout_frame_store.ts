import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { readOnly } from '@noemata/cwd/file_layer/read_only';
import type { File } from '@noemata/cwd/file_system';
import type { FrameStore, FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import {
  openFrameWorkspace,
  type FrameWorkspace,
} from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';

/** Files and cancellation signal used to open a frame store over a checkout. */
export interface CheckoutFiles {
  /** The directory whose files the store reads, usually a project directory. */
  dir: string;
  /** Files that override disk files at matching paths or add new paths. */
  files?: readonly File[];
  /** Signal that cancels the listing. */
  signal: AbortSignal;
}

/**
 * Opens a frame store over every checkout file. Supplied files take precedence
 * over disk files at matching paths. The command works without a deployment
 * connection.
 */
export async function openCheckoutWorkspace(
  checkout: CheckoutFiles,
  options: FrameStoreOptions,
): Promise<FrameWorkspace> {
  const { signal } = checkout;
  return openFrameWorkspace(
    [
      // The supplied files take no writes, so a write through the directory reaches the disk.
      readOnly(new MemoryLayer({ id: 'supplied', files: checkout.files ?? [] })),
      checkoutLayer(checkoutDraft(checkout.dir, signal)),
    ],
    options,
    null,
    signal,
  );
}

/** The store of {@link openCheckoutWorkspace}, for callers that only read. */
export async function openCheckoutFrameStore(
  checkout: CheckoutFiles,
  options: FrameStoreOptions,
): Promise<FrameStore> {
  return (await openCheckoutWorkspace(checkout, options)).store;
}
