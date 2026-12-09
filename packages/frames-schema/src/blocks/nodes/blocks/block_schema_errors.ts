/** Thrown when {@link blockSchemaRef} is resolved before `Block` is registered. */
export class BlockSchemaUnregisteredError extends Error {
  constructor() {
    super('The Block schema was resolved before blocks/index.ts registered it.');
    this.name = 'BlockSchemaUnregisteredError';
  }

  static is(value: unknown): value is BlockSchemaUnregisteredError {
    return value instanceof BlockSchemaUnregisteredError;
  }
}
