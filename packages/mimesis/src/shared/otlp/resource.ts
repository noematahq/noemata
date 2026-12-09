import type { Attributes } from './attributes.ts';

export interface OtelResource {
  attributes: Attributes;
  droppedAttributesCount?: number;
  schemaUrl?: string;
}
