export type Simplify<T> = T extends Record<string, any> ? { [K in keyof T]: T[K] } & {} : T;
