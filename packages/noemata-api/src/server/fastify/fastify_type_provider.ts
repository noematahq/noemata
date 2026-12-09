import {
  type FastifySchemaCompiler,
  type FastifySchemaValidationError,
  type FastifyTypeProvider,
} from 'fastify';
import once from 'lodash-es/once.js';
import { coalesceSchemaErrors, ts, type JSONSchemaType, type Schema } from '@noemata/tinyschema';
import type { OpenAPIParameterObject } from '@noemata/tinyschema/oats';
import { validator } from './validate.ts';

function schemaFromParameters(schema: OpenAPIParameterObject[]): Schema {
  const options = schema.reduce<{ properties: Record<string, Schema<string>>; required: string[] }>(
    (prev, curr) => {
      prev.properties[curr.name] = ts.string();
      if (curr.required) {
        prev.required.push(curr.name);
      }
      return prev;
    },
    { properties: {}, required: [] },
  );

  return ts.object(options.properties, {
    additionalProperties: ts.string(),
    required: options.required,
  });
}

function createTypeChecker(schema: Schema) {
  const compile = once(() => {
    return validator.compile(schema);
  });

  return (value: unknown) => {
    const result = compile()(value);

    if (result.valid) {
      return { value: result.value };
    }

    // Fastify builds each validation message from the request part,
    // `instancePath`, and `message`. A coalesced issue may combine errors and
    // have no single keyword or schema path. Keep `params` empty because the
    // API error handler logs errors and validated values may contain passwords.
    const errors: FastifySchemaValidationError[] = coalesceSchemaErrors(result.errors).map(
      (issue) => ({
        instancePath: issue.pointer,
        message: issue.message,
        keyword: '',
        schemaPath: '',
        params: {},
      }),
    );
    return {
      error: errors,
    };
  };
}

export const SchemaValidatorCompiler: FastifySchemaCompiler<OpenAPIParameterObject[] | Schema> = ({
  schema: schemaPart,
}) => {
  const schema = Array.isArray(schemaPart) ? schemaFromParameters(schemaPart) : schemaPart;

  const typeChecker = createTypeChecker(schema);

  return typeChecker;
};

export interface TypeProvider extends FastifyTypeProvider {
  validator: this['schema'] extends Schema | JSONSchemaType ? Schema<this['schema']> : unknown;
  serializer: this['schema'] extends Schema | JSONSchemaType ? Schema<this['schema']> : unknown;
}
