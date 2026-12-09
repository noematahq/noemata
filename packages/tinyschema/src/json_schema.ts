import type { Required, UnionToIntersection, ValuesType } from 'utility-types';

export interface JSONSchemaFragmentBase {
  $id?: string;
  $anchor?: string;
  $dynamicAnchor?: string;
  $dynamicRef?: string;
  description?: string;
  /** Default value for the property when an instance omits it. */
  default?: unknown;
  /** Completion ordering hint used by `vscode-json-languageservice`. */
  suggestSortText?: string;
  $defs?: Record<string, JSONSchemaType>;
  not?: JSONSchemaType;
  pattern?: string;
  propertyNames?: JSONSchemaType;
  if?: JSONSchemaType;
  then?: JSONSchemaType;
  else?: JSONSchemaType;
}

export interface JSONSchemaDocument extends JSONSchemaFragmentBase {
  $id: string;
  $defs: Record<string, JSONSchemaType>;
}

export type JSONSchemaDraft = 'draft/2020-12' | 'draft/2019-09';

type JSONSchemaAdditionalProperties = boolean | JSONSchemaType;

type JSONSchemaPatternProperties = Record<string, JSONSchemaType>;

export interface JSONSchemaObjectType extends JSONSchemaFragmentBase {
  type: 'object';
  properties: Record<string, JSONSchemaType>;
  required?: string[];
  additionalProperties?: JSONSchemaAdditionalProperties;
  patternProperties?: JSONSchemaPatternProperties;
  minProperties?: number;
  maxProperties?: number;
  propertyNames?: JSONSchemaType | Record<string, JSONSchemaType>;
  dependentSchemas?: Record<string, JSONSchemaType>;
  /** Properties required when the key property is present. */
  dependentRequired?: Record<string, string[]>;
  unevaluatedProperties?: boolean;
}

export interface JSONSchemaStringType extends JSONSchemaFragmentBase {
  type: 'string';
  const?: string;
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
}

export interface JSONSchemaBooleanType extends JSONSchemaFragmentBase {
  type: 'boolean';
  const?: boolean;
  enum?: boolean[];
}

export interface JSONSchemaNumberType extends JSONSchemaFragmentBase {
  type: 'number';
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  /** Divisor the value must be a multiple of; `1` constrains it to an integer. */
  multipleOf?: number;
  const?: number;
  enum?: number[];
}

export interface JSONSchemaNullType extends JSONSchemaFragmentBase {
  type: 'null';
}

export interface JSONSchemaArrayType extends JSONSchemaFragmentBase {
  type: 'array';
  /** Item schema, or positional schemas when serialized for draft 2019-09. */
  items?: JSONSchemaType | boolean | JSONSchemaType[];
  /** Schema for the tail of a draft 2019-09 tuple. */
  additionalItems?: JSONSchemaType | boolean;
  /** Positional schemas for the leading array items. */
  prefixItems?: JSONSchemaType[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
}

export interface JSONSchemaOneOf extends JSONSchemaFragmentBase {
  oneOf: JSONSchemaType[];
  unevaluatedProperties?: boolean;
}

export interface JSONSchemaAnyOf extends JSONSchemaFragmentBase {
  anyOf: JSONSchemaType[];
  unevaluatedProperties?: boolean;
}

export interface JSONSchemaAllOf extends JSONSchemaFragmentBase {
  allOf: JSONSchemaType[];
  unevaluatedProperties?: boolean;
}

type JSONSchemaTypeObject =
  | JSONSchemaObjectType
  | JSONSchemaArrayType
  | JSONSchemaStringType
  | JSONSchemaBooleanType
  | JSONSchemaNumberType
  | JSONSchemaNullType;

type JSONSchemaUnionObject = JSONSchemaOneOf | JSONSchemaAnyOf;

type JSONSchemaReference = { $ref: string } | { $dynamicRef: string };

export type JSONSchemaType =
  | JSONSchemaTypeObject
  | JSONSchemaUnionObject
  | JSONSchemaAllOf
  | JSONSchemaReference
  | JSONSchemaDocument
  | JSONSchemaFragmentBase;

type FromJSONSchemaObjectType<TJSONSchemaType extends JSONSchemaObjectType> =
  TJSONSchemaType extends {
    properties: Record<string, any>;
  }
    ? Required<
        {
          [key in keyof TJSONSchemaType['properties']]?: FromJSONSchemaType<
            TJSONSchemaType['properties'][key]
          >;
        },
        TJSONSchemaType['required'] extends string[] | readonly string[]
          ? ValuesType<TJSONSchemaType['required']>
          : never
      >
    : never;

type FromJSONSchemaArrayType<TJSONSchemaArrayType extends JSONSchemaArrayType> =
  TJSONSchemaArrayType['items'] extends JSONSchemaType
    ? Array<FromJSONSchemaType<TJSONSchemaArrayType['items']>>
    : // `items: false` (a closed tuple) or omitted — the element type comes from
      // `prefixItems`, which the tuple helper types directly.
      unknown[];

type FromJSONSchemaStringType<TJSONSchemaStringType extends JSONSchemaStringType> =
  TJSONSchemaStringType extends { const: string }
    ? TJSONSchemaStringType['const']
    : TJSONSchemaStringType extends { enum: string[] } | { enum: readonly string[] }
      ? ValuesType<TJSONSchemaStringType['enum']>
      : string;

type FromJSONSchemaNumberType<TJSONSchemaNumberType extends JSONSchemaNumberType> =
  TJSONSchemaNumberType extends { const: number } ? TJSONSchemaNumberType['const'] : number;

type FromJSONSchemaBooleanType<TJSONSchemaBooleanType extends JSONSchemaBooleanType> =
  TJSONSchemaBooleanType extends { const: boolean } ? TJSONSchemaBooleanType['const'] : boolean;

type FromJSONSchemaOneOf<TJSONSchemaOneOf extends JSONSchemaOneOf> = FromJSONSchemaType<
  TJSONSchemaOneOf['oneOf'][number]
>;

type FromJSONSchemaAnyOf<TJSONSchemaAnyOf extends JSONSchemaAnyOf> = FromJSONSchemaType<
  TJSONSchemaAnyOf['anyOf'][number]
>;
type FromJSONSchemaAllOf<TJSONSchemaOneOf extends JSONSchemaAllOf> = UnionToIntersection<
  FromJSONSchemaType<TJSONSchemaOneOf['allOf'][number]>
>;

type FromJSONSchemaTypeObject<TJSONSchema extends JSONSchemaTypeObject> = [TJSONSchema] extends [
  JSONSchemaStringType,
]
  ? FromJSONSchemaStringType<TJSONSchema>
  : [TJSONSchema] extends [JSONSchemaNumberType]
    ? FromJSONSchemaNumberType<TJSONSchema>
    : [TJSONSchema] extends [JSONSchemaBooleanType]
      ? FromJSONSchemaBooleanType<TJSONSchema>
      : [TJSONSchema] extends [JSONSchemaNullType]
        ? null
        : [TJSONSchema] extends [JSONSchemaObjectType]
          ? FromJSONSchemaObjectType<TJSONSchema>
          : [TJSONSchema] extends [JSONSchemaArrayType]
            ? FromJSONSchemaArrayType<TJSONSchema>
            : never;

export type FromJSONSchemaType<TJSONSchema extends JSONSchemaType> = [TJSONSchema] extends [
  JSONSchemaTypeObject,
]
  ? FromJSONSchemaTypeObject<TJSONSchema>
  : [TJSONSchema] extends [JSONSchemaAnyOf]
    ? FromJSONSchemaAnyOf<TJSONSchema>
    : [TJSONSchema] extends [JSONSchemaOneOf]
      ? FromJSONSchemaOneOf<TJSONSchema>
      : [TJSONSchema] extends [JSONSchemaAllOf]
        ? FromJSONSchemaAllOf<TJSONSchema>
        : [never];
