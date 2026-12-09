import { ts, type Schema } from '@noemata/tinyschema';

/** Operator props inherit a source; standalone inputs select their own source. */
export function operatorInputSchema<P, S>(props: Schema<P>, standalone: Schema<S>): Schema<P | S> {
  return ts.oneOf([
    ts.allOf([
      props,
      ts.raw({
        not: {
          anyOf: [
            { type: 'array', items: {} },
            { type: 'object', properties: {}, required: ['from'] },
          ],
        },
      }),
    ]),
    standalone,
  ]);
}
