export type Keys<T> = T extends T ? keyof T : never;
