import type { Table as ArrowTable } from '@uwdata/flechette';
import { visitArrowColumnViews } from './arrow_transport_storage.ts';
import { TableBufferScopeError } from './table_buffer_scope_errors.ts';

/** `ArrayBuffer.prototype.transfer` is missing in browsers older than Safari 17.4 and Firefox 122. */
export const CAN_DETACH = typeof ArrayBuffer.prototype.transfer === 'function';

/**
 * Tracks buffers built by synchronous work while the scope is open. When
 * `ArrayBuffer.prototype.transfer` is available, closing the scope detaches
 * buffers from `allocateTableArray` and unshared buffers of tables built
 * during the scope. Indexed reads through detached typed arrays return
 * `undefined`; `DataView` reads throw.
 *
 * Open a scope only around work after which callers will not read a table
 * built during the scope, an array allocated during the scope, or an
 * `ArrayBuffer` viewed by either. Shared buffers and buffers of tables with
 * deferred storage are not detached. One scope can be open in an isolate at
 * a time. Without `ArrayBuffer.prototype.transfer`, the scope detaches no
 * buffers.
 */
export class TableBufferScope implements Disposable {
  /** The open scope of this isolate, which `Table` reports its storage to; `null` when none is open. */
  static open: TableBufferScope | null = null;

  readonly #storages: ArrowTable[] = [];
  /** Buffers of the arrays allocated while this scope is open. */
  readonly #arrays = new Set<ArrayBuffer>();

  constructor() {
    if (TableBufferScope.open !== null) {
      throw new TableBufferScopeError('A table buffer scope is already open in this isolate');
    }
    TableBufferScope.open = this;
  }

  /** Adds the storage of a table constructed while this scope is open. */
  record(storage: ArrowTable): void {
    this.#storages.push(storage);
  }

  /** Whether `buffer` belongs to an array allocated while this scope is open. */
  owns(buffer: ArrayBufferLike): boolean {
    return buffer instanceof ArrayBuffer && this.#arrays.has(buffer);
  }

  /** Adds the buffer of an allocated array, which closing the scope detaches. */
  adopt(buffer: ArrayBuffer): void {
    if (CAN_DETACH) {
      this.#arrays.add(buffer);
    }
  }

  /**
   * Closes the scope. When supported, detaches the buffers of the allocated
   * arrays and every unshared buffer the recorded tables view.
   */
  [Symbol.dispose](): void {
    if (TableBufferScope.open !== this) {
      return;
    }
    TableBufferScope.open = null;
    if (!CAN_DETACH) {
      return;
    }
    for (const storage of this.#storages) {
      visitArrowColumnViews(storage, ({ buffer }) => {
        // A detached buffer has no bytes, so a buffer that several views
        // share is detached once. Module-level empty views keep their buffers.
        if (buffer instanceof ArrayBuffer && buffer.byteLength > 0) {
          buffer.transfer(0);
        }
      });
    }
    for (const buffer of this.#arrays) {
      if (buffer.byteLength > 0) {
        buffer.transfer(0);
      }
    }
  }
}
