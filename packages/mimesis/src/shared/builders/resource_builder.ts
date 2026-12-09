import type { Attributes } from '../otlp/attributes.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { Rand } from '../rand/rand.ts';
import { ScopeBuilder, type ScopeBuilderInit } from './scope_builder.ts';

export class ResourceBuilder {
  private readonly _resource: OtelResource;
  private readonly _rand: Rand;

  constructor(attributes: Attributes, rand: Rand, schemaUrl?: string) {
    this._resource = { attributes, schemaUrl };
    this._rand = rand;
  }

  resource(): OtelResource {
    return this._resource;
  }

  attributes(more: Attributes): ResourceBuilder {
    return new ResourceBuilder(
      { ...this._resource.attributes, ...more },
      this._rand,
      this._resource.schemaUrl,
    );
  }

  scope(init: ScopeBuilderInit): ScopeBuilder {
    return new ScopeBuilder(this._resource, this._rand, init);
  }
}
