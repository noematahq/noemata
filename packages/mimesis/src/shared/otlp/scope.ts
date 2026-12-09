import type { Attributes } from './attributes.ts';

export interface OtelInstrumentationScope {
  name: string;
  version?: string;
  attributes?: Attributes;
  droppedAttributesCount?: number;
  schemaUrl?: string;
}
