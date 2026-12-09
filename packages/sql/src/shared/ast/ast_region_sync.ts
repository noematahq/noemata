/**
 * The values that carry AST regions from their owner to the holder of one
 * worker (`ASTRegionSender`, `ASTRegionHolder`), as runs of a task's or a
 * control's flat array.
 *
 * Regions run: the number of regions, then each region.
 *
 * Region: its ID, its flags ({@link AST_REGION_KEPT},
 * {@link AST_REGION_SHARED}), the owner's `indexCount`, `freePoint` and
 * `writePoint`, and a sync:
 *
 * - {@link AST_SYNC_NONE}: the holder has the kept region in the state
 *   above or a later one.
 * - {@link AST_SYNC_BUFFERS}, for a shared region: the index count of the
 *   view the sync is made for, the number of buffers, and the buffer of
 *   each chunk from that index.
 * - {@link AST_SYNC_WORDS}, for a plain region: the index count, free point
 *   and write point of the view the sync is made for, the number of
 *   chunks, and each chunk ({@link AST_SYNC_CHUNK_VALUES} values): its
 *   index, the number of chunk indexes it takes, the bytes that the holder
 *   allocates for its copy, its generation, the words in use and the
 *   strings of the view's copy, the owner's number of strings, and
 *   `ASTChunk.since` for that copy. A chunk whose generation differs from
 *   the view's was freed, and its copy counts as having no words in use.
 *
 *   A kept region lists each chunk that the view lacks, that the region
 *   freed since the view's sync, or that gained words, and the bytes are
 *   those of the owner's buffer, because a later sync adds words to the
 *   copy. A region that is not kept lists the chunks that hold a string or
 *   a fragment, and the bytes are those of the words and the strings in
 *   use, because its copy lasts one task. The holder gives the chunk
 *   indexes that such a sync leaves out to header-only chunks with the
 *   generation {@link AST_ABSENT_CHUNK_GENERATION}, so a reference into a
 *   chunk that the region emptied is read as stale.
 *
 * A task carries a regions run in which each kept region has
 * {@link AST_SYNC_NONE} and every other region a sync from zeroes, which
 * carries every chunk in use.
 *
 * The {@link AST_SYNC_REGIONS} control carries the fingerprint of the
 * format (`AST_REGIONS_FINGERPRINT`) and a regions run of kept regions,
 * each with a sync made for the state of that worker's view: from zeroes
 * for a worker without the region. The {@link AST_DISPOSE_REGIONS} control
 * carries the IDs of disposed kept regions. The {@link AST_FREE_CHUNKS}
 * control carries each freed chunk's region ID, first index and index count.
 * The sender posts pending frees before the next dispatch sync or in a
 * microtask after the free, whichever happens first.
 *
 * A reader of a run whose counts are negative or no integers, whose sync
 * has an unknown kind, or that ends after its message throws
 * `ASTSyncError`.
 *
 * @module
 */

/** The control of a worker's channel that brings its holder to the owner's state of kept regions. */
export const AST_SYNC_REGIONS = 'syncRegions';

/** The control of a worker's channel that drops the holder's views of disposed kept regions. */
export const AST_DISPOSE_REGIONS = 'disposeRegions';

/** The control of a worker's channel that names the chunks of kept regions that their owner freed. */
export const AST_FREE_CHUNKS = 'freeChunks';

/** The values of a freed chunk in an {@link AST_FREE_CHUNKS} control: the region ID, the first chunk index and the number of indexes. */
export const AST_FREED_CHUNK_VALUES = 3;

/** The values of a region before its sync: its ID, its flags, its three points and the kind of the sync. */
export const AST_REGION_STATE_VALUES = 6;

/** The flag of a region whose fragments outlive a statement, which a holder keeps between tasks. */
export const AST_REGION_KEPT = 1;
/** The flag of a region of `SharedArrayBuffer`s, which a holder reads in place. */
export const AST_REGION_SHARED = 2;

export const AST_SYNC_NONE = 0;
export const AST_SYNC_BUFFERS = 1;
export const AST_SYNC_WORDS = 2;

/** The values of a chunk in an {@link AST_SYNC_WORDS} sync. */
export const AST_SYNC_CHUNK_VALUES = 8;

/**
 * The generation of the header-only chunk that a holder puts at the chunk
 * indexes a sync leaves out. A region counts generations up from zero, so
 * no fragment handle and no reference record holds this generation.
 */
export const AST_ABSENT_CHUNK_GENERATION = -1;
