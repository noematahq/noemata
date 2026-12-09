import type { GenericHelper } from './helpers.ts';
import type { Schema } from './schema.ts';
import { DefinitionSchema, LazySchemaImpl, isSchemaBase } from './schema.ts';
import { GenericSchemaError } from './generic_schema_error.ts';

/** A memoized generic application, serialized as an ordinary named definition. */
export class GenericSchema extends DefinitionSchema {
  constructor(name: string, factory: () => Schema) {
    super(name, new LazySchemaImpl(factory));
  }
}

interface ApplicationCache {
  arguments: WeakMap<Schema, ApplicationCache>;
  schema?: GenericSchema;
}

function cacheNode(): ApplicationCache {
  return { arguments: new WeakMap() };
}

/** Binds concrete arguments before constructing the body, preserving lexical scope. */
export const createGeneric: GenericHelper = ((
  name: string,
  parameters: Record<string, Schema>,
  body: (arguments_: Record<string, Schema>) => Schema,
) => {
  if (name.length === 0) {
    throw new GenericSchemaError('ts.generic requires a nonempty definition name.');
  }
  const keys = Object.keys(parameters);
  const root = cacheNode();
  return (arguments_: Record<string, Schema>) => {
    if (
      Object.keys(arguments_).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(arguments_, key))
    ) {
      throw new GenericSchemaError(
        `ts.generic ${name} requires exactly these arguments: ${keys.join(', ')}.`,
      );
    }
    let cache = root;
    for (const key of keys) {
      const argument = arguments_[key];
      if (!isSchemaBase(argument)) {
        throw new GenericSchemaError(`ts.generic ${name}: argument "${key}" is not a schema.`);
      }
      let next = cache.arguments.get(argument);
      if (!next) {
        next = cacheNode();
        cache.arguments.set(argument, next);
      }
      cache = next;
    }
    if (!cache.schema) {
      const bound = Object.freeze(Object.fromEntries(keys.map((key) => [key, arguments_[key]])));
      const application: GenericSchema = new GenericSchema(name, (): Schema => {
        const schema = body(bound);
        if (!isSchemaBase(schema) || schema === application) {
          throw new GenericSchemaError(
            `ts.generic ${name} must return a schema body; recursive calls must occur in a child position.`,
          );
        }
        return schema;
      });
      cache.schema = application;
    }
    return cache.schema;
  };
}) as GenericHelper;
