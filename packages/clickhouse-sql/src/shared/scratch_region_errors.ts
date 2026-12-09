/** Thrown when a scratch region is released while a print or render that acquired a region after it is in progress. */
export class ScratchRegionOrderError extends Error {
  constructor() {
    super('A scratch region is released before the regions acquired after it.');
    this.name = 'ScratchRegionOrderError';
  }

  static is(error: unknown): error is ScratchRegionOrderError {
    return error instanceof ScratchRegionOrderError;
  }
}
