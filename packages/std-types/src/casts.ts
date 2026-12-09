export type ToNumber<S> = S extends number ? S : S extends `${infer N extends number}` ? N : number;
