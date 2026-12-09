import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import {
  expressionShape,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema } from '../index.ts';

export function tableFactoryExpressionSchema<const TKey extends string, TInput>(
  name: string,
  key: TKey,
  input: Schema<TInput>,
): Definition<Record<TKey, Expressible<TInput>>> {
  const value = ts.lazy(() => ts.ifThenElse(expressionShape, expressionSchema, input)) as Schema<
    Expressible<TInput>
  >;
  const properties = { [key]: value } as Record<TKey, Schema<Expressible<TInput>>>;
  return blocksDocument.def(
    name,
    ts.robject(properties) as Schema<Record<TKey, Expressible<TInput>>>,
  );
}
