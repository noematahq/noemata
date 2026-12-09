/**
 * The arena bytes that recent results needed, which sizes the result block
 * of the next task (`ArenaPublications.acquire`). A statement that has an
 * owner across runs, such as an `InstanceStatement`, has its own size, which
 * that owner holds. Every other task uses the one size that
 * `ArenaPublications` keeps for all of them. The main thread updates a size
 * when it decodes a result. 0 means that no result was measured yet.
 */
export class ArenaResultSize {
  bytes = 0;

  /**
   * Records a result that needed `needed` arena bytes. A larger result raises
   * the size to `needed`. A smaller result lowers the size by one 64th, to no
   * less than `needed`, so that a statement whose results alternate between
   * sizes keeps a block for the larger one.
   */
  record(needed: number): void {
    this.bytes = Math.max(needed, this.bytes - (this.bytes >>> 6));
  }
}
