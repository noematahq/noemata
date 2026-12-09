import { ResourceBuilder } from './builders/resource_builder.ts';
import type { Attributes } from './otlp/attributes.ts';
import { rand, type Rand } from './rand/rand.ts';

interface MimesisOptions {
  /** Seed for the deterministic RNG. Strings are hashed to 32 bits. Defaults to a fixed value. */
  seed?: number | string;
}

export interface Mimesis {
  /** Begin a resource using this instance's RNG. */
  resource(attributes: Attributes, schemaUrl?: string): ResourceBuilder;
  /** The RNG used for all sampling in this instance. */
  rand: Rand;
}

export function mimesis(options: MimesisOptions = {}): Mimesis {
  const r = rand(options);
  return {
    resource: (attributes, schemaUrl) => new ResourceBuilder(attributes, r, schemaUrl),
    rand: r,
  };
}
